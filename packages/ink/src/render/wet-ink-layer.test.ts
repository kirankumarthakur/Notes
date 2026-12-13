import type { StrokeSamplePoint, StrokeSamples } from '@inkleaf/core';
import { StrokeSamplesBuilder, strokeSamplesFromPoints } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import { brushHalfWidths } from '../geometry/brush';
import type { PathCommand } from '../geometry/path-sink';
import { RecordingPathSink, flattenPathCommands, isPointInFilledPath } from '../geometry/path-sink';
import { buildStrokePath } from '../geometry/stroke-shape';
import { HIGHLIGHTER_STYLE, PEN_STYLE } from '../testing/ink-fixtures';
import type { PaintOperationOf } from '../testing/recording-canvas';
import { RecordingCanvas } from '../testing/recording-canvas';
import { createSeededRandom } from '../testing/seeded-random';
import type { Viewport } from '../viewport';
import { CanvasSurface } from './canvas-surface';
import { darkThemeInkColor } from './ink-color';
import type { WetStroke } from './wet-ink-layer';
import { WetInkLayer, addTraceCapsulesToPath } from './wet-ink-layer';

const VIEWPORT: Viewport = {
  pageOriginX: 10,
  pageOriginY: 20,
  zoom: 2,
  surfaceWidth: 400,
  surfaceHeight: 300,
};
const CANVAS_SIZE = { cssWidth: 400, cssHeight: 300, pixelWidth: 800, pixelHeight: 600 };
const PEN: WetStroke = { style: PEN_STYLE, input: 'pen' };
const MOUSE: WetStroke = { style: PEN_STYLE, input: 'mouse' };

function createLayer(): { canvas: RecordingCanvas; surface: CanvasSurface; layer: WetInkLayer } {
  const canvas = new RecordingCanvas();
  const surface = new CanvasSurface(canvas);
  surface.resize(CANVAS_SIZE);
  canvas.takeOperations();
  return { canvas, surface, layer: new WetInkLayer({ surface, opacityTarget: canvas }) };
}

/** A wandering trace; with `hasPressure` false it is what a mouse produces. */
function trace(seed: number, count: number, hasPressure: boolean): StrokeSamplePoint[] {
  const random = createSeededRandom(seed);
  const points: StrokeSamplePoint[] = [];
  let x = 60;
  let y = 60;
  for (let index = 0; index < count; index += 1) {
    points.push(
      hasPressure
        ? { x, y, pressure: random.between(0.1, 1), timeMs: index * 8 }
        : { x, y, timeMs: index * 8 },
    );
    x += random.between(-2, 9);
    y += random.between(-6, 6);
  }
  return points;
}

/** Feeds `points` to the layer in batches, as pointer events deliver them. */
function draw(
  layer: WetInkLayer,
  points: readonly StrokeSamplePoint[],
  batchSize = 3,
): StrokeSamples {
  const builder = new StrokeSamplesBuilder();
  points.forEach((point, index) => {
    builder.append(point);
    if ((index + 1) % batchSize === 0 || index === points.length - 1) {
      layer.extend(builder.view());
    }
  });
  return builder.build();
}

function fillCommands(fills: readonly PaintOperationOf<'fill'>[]): PathCommand[] {
  return fills.flatMap((fill) => [...fill.commands]);
}

describe('WetInkLayer', () => {
  it('paints nothing before a stroke begins and refuses samples', () => {
    const { canvas, layer } = createLayer();
    expect(layer.isActive).toBe(false);
    expect(() => layer.extend(strokeSamplesFromPoints([{ x: 0, y: 0 }]))).toThrow(TypeError);
    expect(() => layer.finish(strokeSamplesFromPoints([{ x: 0, y: 0 }]))).toThrow(TypeError);
    expect(canvas.operations).toEqual([]);
  });

  it('shows a dot as soon as a pressure-sensing pen lands', () => {
    const { canvas, layer } = createLayer();
    layer.begin(PEN, VIEWPORT);
    const samples = strokeSamplesFromPoints([{ x: 50, y: 60, pressure: 0.5, timeMs: 0 }]);

    const progress = layer.extend(samples);

    expect(progress.settledSampleCount).toBe(1);
    const fills = canvas.operationsOf('fill');
    expect(fills).toHaveLength(1);
    expect(fills[0]).toMatchObject({
      path: null,
      fillRule: 'nonzero',
      fillStyle: '#1a1a1a',
      transform: [4, 0, 0, 4, -40, -80],
      clip: null,
    });
    const radius = progress.halfWidths[0] ?? 0;
    expect(fills[0]?.commands).toEqual([
      { type: 'moveTo', x: 50 + radius, y: 60 },
      { type: 'arc', centerX: 50, centerY: 60, radius, startAngle: 0, endAngle: 2 * Math.PI },
      { type: 'closePath' },
    ]);
  });

  it('adds only the new capsules on each batch and never clears', () => {
    const { canvas, layer } = createLayer();
    layer.begin(PEN, VIEWPORT);
    const points = trace(1, 9, true);
    const builder = new StrokeSamplesBuilder();
    const capsulesPerFill: number[] = [];
    points.forEach((point, index) => {
      builder.append(point);
      if (index % 3 === 2) {
        const before = canvas.operationsOf('fill').length;
        layer.extend(builder.view());
        const fill = canvas.operationsOf('fill')[before];
        capsulesPerFill.push(
          fill?.commands.filter((command) => command.type === 'closePath').length ?? 0,
        );
      }
    });
    // Three samples make the start dot and two capsules; each later batch three capsules.
    expect(capsulesPerFill).toEqual([3, 3, 3]);
    expect(canvas.operationsOf('clearRect')).toEqual([]);

    layer.extend(builder.view());
    expect(canvas.operationsOf('fill')).toHaveLength(3);
  });

  it('has painted exactly the capsules of the committed stroke when the pen lifts', () => {
    for (const [stroke, hasPressure] of [
      [PEN, true],
      [MOUSE, false],
    ] as const) {
      const { canvas, layer } = createLayer();
      layer.begin(stroke, VIEWPORT);
      const samples = draw(layer, trace(7, 23, hasPressure));
      layer.finish(samples);

      const committed = new RecordingPathSink();
      buildStrokePath(committed, {
        style: PEN_STYLE,
        samples,
        input: stroke.input,
        transform: null,
        cuts: [],
      });
      const wet = fillCommands(canvas.operationsOf('fill'));
      // Apart from the start dot, the wet canvas holds the committed capsules, command for
      // command, in order.
      const startDot = 3;
      expect(wet.slice(startDot)).toEqual(committed.commands);

      // And the dot lies inside the committed shape, so it adds nothing to it.
      const committedPolygons = flattenPathCommands(committed.commands);
      for (const point of flattenPathCommands(wet.slice(0, startDot)).flat()) {
        const center = { x: samples.positions[0] ?? 0, y: samples.positions[1] ?? 0 };
        const inward = {
          x: point.x + (center.x - point.x) * 0.01,
          y: point.y + (center.y - point.y) * 0.01,
        };
        expect(isPointInFilledPath(inward, committedPolygons)).toBe(true);
      }
    }
  });

  it('leaves the unsettled tail of a sensor-less stroke off the canvas until the pen lifts', () => {
    const { canvas, layer } = createLayer();
    layer.begin(MOUSE, VIEWPORT);
    const builder = new StrokeSamplesBuilder();
    const points = trace(3, 12, false);
    for (const point of points.slice(0, 4)) {
      builder.append(point);
    }
    // With four samples every half-width may still change: nothing can be painted for good.
    expect(layer.extend(builder.view()).settledSampleCount).toBe(0);
    expect(canvas.operationsOf('fill')).toEqual([]);

    for (const point of points.slice(4)) {
      builder.append(point);
    }
    const progress = layer.extend(builder.view());
    expect(progress.settledSampleCount).toBe(8);
    expect(progress.halfWidths).toHaveLength(12);
    const closeCount = (): number =>
      fillCommands(canvas.operationsOf('fill')).filter((command) => command.type === 'closePath')
        .length;
    // The start dot and the seven capsules between the eight settled samples.
    expect(closeCount()).toBe(8);

    layer.finish(builder.build());
    expect(closeCount()).toBe(12);
  });

  it('paints a dot for a tap at pen-up, whatever the device', () => {
    const { canvas, layer } = createLayer();
    layer.begin(MOUSE, VIEWPORT);
    const samples = strokeSamplesFromPoints([{ x: 50, y: 60, timeMs: 0 }]);
    layer.extend(samples);
    expect(canvas.operationsOf('fill')).toEqual([]);
    layer.finish(samples);
    const radius = brushHalfWidths(PEN_STYLE.brush, samples, PEN_STYLE.width, 'mouse')[0] ?? 0;
    expect(canvas.operationsOf('fill')[0]?.commands[1]).toMatchObject({
      type: 'arc',
      centerX: 50,
      centerY: 60,
      radius,
    });
  });

  it('paints translucent ink opaque and gives the canvas the alpha instead', () => {
    const { canvas, layer } = createLayer();
    layer.begin({ style: HIGHLIGHTER_STYLE, input: 'pen' }, VIEWPORT);
    draw(layer, trace(5, 6, true));
    expect(canvas.style.opacity).toBe(String(128 / 255));
    for (const fill of canvas.operationsOf('fill')) {
      expect(fill).toMatchObject({ fillStyle: '#ffe066', globalAlpha: 1 });
    }

    layer.begin(PEN, VIEWPORT);
    expect(canvas.style.opacity).toBe('1');
  });

  it('maps the colour for display', () => {
    const canvas = new RecordingCanvas();
    const surface = new CanvasSurface(canvas);
    surface.resize(CANVAS_SIZE);
    const layer = new WetInkLayer({ surface, colorMap: darkThemeInkColor });
    layer.begin(PEN, VIEWPORT);
    draw(layer, trace(5, 3, true));
    expect(canvas.operationsOf('fill')[0]?.fillStyle).toBe('#e5e5e5');
    // Without an opacity target the element's style is left alone.
    expect(canvas.style.opacity).toBe('');
  });

  it('wipes the canvas when the stroke is cleared, and only if it painted', () => {
    const { canvas, layer } = createLayer();
    layer.clear();
    expect(canvas.operations).toEqual([]);

    layer.begin(PEN, VIEWPORT);
    draw(layer, trace(5, 4, true));
    expect(layer.isActive).toBe(true);
    canvas.takeOperations();
    layer.clear();
    expect(layer.isActive).toBe(false);
    expect(canvas.operations).toMatchObject([
      { type: 'clearRect', rect: { x: 0, y: 0, width: 800, height: 600 } },
    ]);
    layer.clear();
    expect(canvas.operations).toHaveLength(1);
  });

  it('starts each stroke on a clean canvas', () => {
    const { canvas, layer } = createLayer();
    layer.begin(PEN, VIEWPORT);
    draw(layer, trace(5, 4, true));
    canvas.takeOperations();
    layer.begin(PEN, VIEWPORT);
    expect(canvas.operations.map((operation) => operation.type)).toEqual(['clearRect']);
    const samples = draw(layer, trace(6, 4, true));
    // The new stroke is painted from its own first capsule.
    expect(
      fillCommands(canvas.operationsOf('fill')).filter((c) => c.type === 'closePath'),
    ).toHaveLength(samples.count);
  });

  it('repaints the stroke from its start after the viewport changes', () => {
    const { canvas, layer } = createLayer();
    layer.begin(PEN, VIEWPORT);
    const points = trace(9, 6, true);
    const samples = draw(layer, points);
    canvas.takeOperations();

    layer.setViewport({ ...VIEWPORT, zoom: 3 });
    layer.extend(samples);

    expect(canvas.operations.map((operation) => operation.type)).toEqual(['clearRect', 'fill']);
    const [fill] = canvas.operationsOf('fill');
    expect(fill?.transform).toEqual([6, 0, 0, 6, -60, -120]);
    expect(fill?.commands.filter((command) => command.type === 'closePath')).toHaveLength(6);
  });

  it('repaints the stroke from its start after the bitmap was resized', () => {
    const { canvas, surface, layer } = createLayer();
    layer.begin(PEN, VIEWPORT);
    const samples = draw(layer, trace(9, 6, true));
    surface.resize({ ...CANVAS_SIZE, pixelWidth: 1_200, pixelHeight: 900 });
    canvas.takeOperations();

    layer.extend(samples);

    expect(canvas.operations.map((operation) => operation.type)).toEqual(['fill']);
    const [fill] = canvas.operationsOf('fill');
    expect(fill?.transform).toEqual([6, 0, 0, 6, -60, -120]);
    expect(fill?.commands.filter((command) => command.type === 'closePath')).toHaveLength(6);
  });

  it('ends the stroke on destroy', () => {
    const { layer } = createLayer();
    layer.begin(PEN, VIEWPORT);
    layer.destroy();
    expect(layer.isActive).toBe(false);
  });
});

describe('addTraceCapsulesToPath', () => {
  const samples = strokeSamplesFromPoints([
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 20, y: 0 },
    { x: 30, y: 0 },
  ]);
  const halfWidths = new Float32Array([1, 2, 3, 4]);
  const capsuleCount = (first: number, last: number): number => {
    const sink = new RecordingPathSink();
    addTraceCapsulesToPath(sink, samples, halfWidths, first, last);
    return sink.commands.filter((command) => command.type === 'closePath').length;
  };

  it('adds the capsules of a range, clamped to the trace', () => {
    expect(capsuleCount(0, 2)).toBe(3);
    expect(capsuleCount(1, 1)).toBe(1);
    expect(capsuleCount(-5, 50)).toBe(3);
    expect(capsuleCount(2, 1)).toBe(0);
    expect(capsuleCount(3, 3)).toBe(0);
  });

  it('gives a trace of one sample its disc', () => {
    const sink = new RecordingPathSink();
    addTraceCapsulesToPath(
      sink,
      strokeSamplesFromPoints([{ x: 5, y: 5 }]),
      new Float32Array([2]),
      0,
      0,
    );
    expect(sink.commands[1]).toMatchObject({ type: 'arc', centerX: 5, centerY: 5, radius: 2 });
  });
});
