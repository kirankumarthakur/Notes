import type { ElementId, PageDocument, Rect } from '@inkleaf/core';
import {
  createPageDocument,
  rectContainsRect,
  scalingAffine,
  translationAffine,
} from '@inkleaf/core';
import { afterEach, describe, expect, it } from 'vitest';
import { InkScene } from '../scene/ink-scene';
import { HIGHLIGHTER_STYLE, PEN_STYLE, lineStroke } from '../testing/ink-fixtures';
import type { PaintOperation, PaintOperationOf } from '../testing/recording-canvas';
import { RecordingCanvas, createRecordingPath } from '../testing/recording-canvas';
import type { Viewport } from '../viewport';
import { CanvasSurface } from './canvas-surface';
import { darkThemeInkColor } from './ink-color';
import { StrokePathCache } from './stroke-path-cache';
import type { StrokeRendererOptions } from './stroke-renderer';
import { StrokeRenderer } from './stroke-renderer';

const VIEWPORT: Viewport = {
  pageOriginX: 0,
  pageOriginY: 0,
  zoom: 1,
  surfaceWidth: 400,
  surfaceHeight: 300,
};
/** The surface at a device pixel ratio of 2. */
const CANVAS_SIZE = { cssWidth: 400, cssHeight: 300, pixelWidth: 800, pixelHeight: 600 };

interface Fixture {
  readonly page: PageDocument;
  readonly scene: InkScene;
  readonly canvas: RecordingCanvas;
  readonly surface: CanvasSurface;
  readonly cache: StrokePathCache;
  readonly renderer: StrokeRenderer;
  readonly backCanvas: RecordingCanvas;
  /** Makes every later reading of the clock this much later than the one before. */
  setPaintCostMs(costMs: number): void;
}

const fixtures: Fixture[] = [];

function createFixture(
  options: Partial<StrokeRendererOptions> & { hasBackBuffer?: boolean } = {},
): Fixture {
  const page = createPageDocument();
  const scene = new InkScene(page);
  const canvas = new RecordingCanvas();
  const surface = new CanvasSurface(canvas);
  surface.resize(CANVAS_SIZE);
  const backCanvas = new RecordingCanvas();
  const cache = new StrokePathCache({ createPath: createRecordingPath });
  let timeMs = 0;
  let costMs = 0;
  const { hasBackBuffer = false, ...rendererOptions } = options;
  const renderer = new StrokeRenderer({
    surface,
    scene,
    layer: 'over-text',
    pathCache: cache,
    now: () => {
      timeMs += costMs;
      return timeMs;
    },
    ...(hasBackBuffer ? { backBuffer: new CanvasSurface(backCanvas) } : {}),
    ...rendererOptions,
  });
  const fixture: Fixture = {
    page,
    scene,
    canvas,
    surface,
    cache,
    renderer,
    backCanvas,
    setPaintCostMs: (cost) => {
      costMs = cost;
    },
  };
  fixtures.push(fixture);
  return fixture;
}

afterEach(() => {
  for (const fixture of fixtures.splice(0)) {
    fixture.renderer.destroy();
    fixture.scene.destroy();
    fixture.page.destroy();
  }
});

/** A horizontal pen stroke `row` rows down the page, 20 units apart. */
function addRow(page: PageDocument, row: number, from = 20, to = 120): ElementId {
  return page.addStroke(lineStroke({ x: from, y: 20 + row * 20 }, { x: to, y: 20 + row * 20 }));
}

function renderUntilDone(renderer: StrokeRenderer, maxFrames = 100): number {
  let frames = 0;
  while (renderer.needsRender) {
    frames += 1;
    if (frames > maxFrames) {
      throw new Error('The renderer never finished');
    }
    renderer.render();
  }
  return frames;
}

function fillsOf(operations: readonly PaintOperation[]): PaintOperationOf<'fill'>[] {
  return operations.filter(
    (operation): operation is PaintOperationOf<'fill'> => operation.type === 'fill',
  );
}

/** The ids of the strokes whose cached path each fill painted, in painting order. */
function paintedIds(fixture: Fixture, operations: readonly PaintOperation[]): ElementId[] {
  const ids: ElementId[] = [];
  for (const operation of fillsOf(operations)) {
    for (const sceneStroke of fixture.scene.strokes()) {
      if (fixture.cache.has(sceneStroke.id)) {
        if (fixture.cache.fillPath(sceneStroke).path === operation.path) {
          ids.push(sceneStroke.id);
        }
      }
    }
  }
  return ids;
}

describe('StrokeRenderer full repaints', () => {
  it('does nothing until it has a viewport', () => {
    const fixture = createFixture();
    addRow(fixture.page, 0);
    expect(fixture.renderer.needsRender).toBe(false);
    expect(fixture.renderer.render()).toBe(false);
    expect(fixture.canvas.operationsOf('fill')).toEqual([]);
    expect(fixture.renderer.paintedViewport).toBeNull();
  });

  it('clears the canvas and fills every visible stroke of its layer in paint order', () => {
    const fixture = createFixture();
    const first = addRow(fixture.page, 0);
    const second = addRow(fixture.page, 1);
    fixture.page.addStroke(
      lineStroke({ x: 20, y: 30 }, { x: 120, y: 30 }, 5, { style: HIGHLIGHTER_STYLE }),
    );
    const third = addRow(fixture.page, 2);
    fixture.page.bringToFront([first]);
    fixture.canvas.takeOperations();

    fixture.renderer.setViewport(VIEWPORT);
    expect(fixture.renderer.needsRender).toBe(true);
    expect(fixture.renderer.render()).toBe(false);

    const operations = fixture.canvas.takeOperations();
    expect(operations[0]).toMatchObject({
      type: 'clearRect',
      rect: { x: 0, y: 0, width: 800, height: 600 },
      transform: [1, 0, 0, 1, 0, 0],
    });
    expect(operations.filter((operation) => operation.type === 'clearRect')).toHaveLength(1);
    expect(paintedIds(fixture, operations)).toEqual([second, third, first]);
    for (const fill of fillsOf(operations)) {
      expect(fill).toMatchObject({
        fillRule: 'nonzero',
        fillStyle: PEN_STYLE.color,
        transform: [2, 0, 0, 2, 0, 0],
        clip: null,
        globalAlpha: 1,
      });
    }
    expect(fixture.renderer.needsRender).toBe(false);
    expect(fixture.renderer.paintedViewport).toEqual(VIEWPORT);
  });

  it('skips strokes outside the viewport', () => {
    const fixture = createFixture();
    const visible = addRow(fixture.page, 0);
    fixture.page.addStroke(lineStroke({ x: 2_000, y: 20 }, { x: 2_100, y: 20 }));
    const partly = fixture.page.addStroke(lineStroke({ x: 390, y: 200 }, { x: 900, y: 200 }));
    fixture.renderer.setViewport(VIEWPORT);
    fixture.renderer.render();
    expect(paintedIds(fixture, fixture.canvas.operations)).toEqual([visible, partly]);
    expect(fixture.cache.size).toBe(2);
  });

  it('paints under the viewport transform, scaled to the bitmap', () => {
    const fixture = createFixture();
    fixture.page.addStroke(lineStroke({ x: 520, y: 320 }, { x: 560, y: 320 }));
    fixture.renderer.setViewport({ ...VIEWPORT, pageOriginX: 500, pageOriginY: 300, zoom: 3 });
    fixture.renderer.render();
    expect(fillsOf(fixture.canvas.operations).map((fill) => fill.transform)).toEqual([
      [6, 0, 0, 6, -3_000, -1_800],
    ]);
  });

  it('fills a highlighter once, in its translucent colour, on the under-text canvas only', () => {
    const fixture = createFixture({ layer: 'under-text' });
    addRow(fixture.page, 0);
    // A highlighter stroke that doubles back over itself.
    const highlight = fixture.page.addStroke({
      ...lineStroke({ x: 20, y: 100 }, { x: 120, y: 100 }, 6),
      style: HIGHLIGHTER_STYLE,
    });
    fixture.page.addStroke(
      lineStroke({ x: 120, y: 104 }, { x: 20, y: 104 }, 6, { style: HIGHLIGHTER_STYLE }),
    );
    fixture.renderer.setViewport(VIEWPORT);
    fixture.renderer.render();

    const fills = fillsOf(fixture.canvas.operations);
    expect(fills).toHaveLength(2);
    expect(paintedIds(fixture, fixture.canvas.operations)[0]).toBe(highlight);
    for (const fill of fills) {
      // One fill of the whole stroke with the non-zero rule: overlap inside it cannot darken.
      expect(fill).toMatchObject({ fillStyle: '#ffe06680', fillRule: 'nonzero', globalAlpha: 1 });
    }
  });

  it('places a transformed stroke by composing its transform, without a new path', () => {
    const fixture = createFixture();
    const id = addRow(fixture.page, 0);
    fixture.renderer.setViewport(VIEWPORT);
    fixture.renderer.render();
    const [original] = fillsOf(fixture.canvas.takeOperations());

    fixture.scene.setProvisionalTransform([id], translationAffine(30, 40));
    fixture.renderer.render();

    const [moved] = fillsOf(fixture.canvas.takeOperations());
    expect(moved?.path).toBe(original?.path);
    expect(moved?.transform).toEqual([2, 0, 0, 2, 60, 80]);
  });

  it('draws a stroke thinner than a pixel as a one-pixel hairline', () => {
    const fixture = createFixture();
    const thin = fixture.page.addStroke(
      lineStroke({ x: 100, y: 100 }, { x: 900, y: 100 }, 5, {
        style: { ...PEN_STYLE, width: 2 },
      }),
    );
    const thick = fixture.page.addStroke(
      lineStroke({ x: 100, y: 300 }, { x: 900, y: 300 }, 5, {
        style: { ...PEN_STYLE, width: 40 },
      }),
    );
    // At 10 % on a 2× display a page unit is 0.2 pixels: the pen is under half a pixel wide.
    fixture.renderer.setViewport({ ...VIEWPORT, zoom: 0.1 });
    fixture.renderer.render();

    const strokes = fixture.canvas.operationsOf('stroke');
    expect(strokes).toHaveLength(1);
    expect(strokes[0]).toMatchObject({
      strokeStyle: PEN_STYLE.color,
      lineCap: 'round',
      lineJoin: 'round',
      transform: [0.2, 0, 0, 0.2, 0, 0],
    });
    // One bitmap pixel, expressed in the page units the path is in.
    expect(strokes[0]?.lineWidth).toBeCloseTo(5, 9);
    const thinStroke = fixture.scene.getStroke(thin);
    expect(thinStroke && fixture.cache.hairlinePath(thinStroke).path).toBe(strokes[0]?.path);
    expect(paintedIds(fixture, fixture.canvas.operations)).toEqual([thick]);
  });

  it('keeps a hairline one pixel wide when the stroke is scaled by its transform', () => {
    const fixture = createFixture();
    const id = fixture.page.addStroke(
      lineStroke({ x: 100, y: 100 }, { x: 400, y: 100 }, 5, {
        style: { ...PEN_STYLE, width: 1 },
      }),
    );
    fixture.page.transformElements([id], scalingAffine(2, 2));
    fixture.renderer.setViewport({ ...VIEWPORT, zoom: 0.1 });
    fixture.renderer.render();

    const [hairline] = fixture.canvas.operationsOf('stroke');
    expect(hairline?.transform).toEqual([0.4, 0, 0, 0.4, 0, 0]);
    // The path is in the stroke's own space, where a bitmap pixel is 2.5 units.
    expect(hairline?.lineWidth).toBeCloseTo(2.5, 9);
  });

  it('absorbs pending damage into a full repaint', () => {
    const fixture = createFixture();
    fixture.renderer.setViewport(VIEWPORT);
    fixture.renderer.render();
    fixture.canvas.takeOperations();

    addRow(fixture.page, 0);
    fixture.renderer.setViewport({ ...VIEWPORT, pageOriginY: 5 });
    expect(fixture.renderer.render()).toBe(false);

    expect(fixture.canvas.operations.map((operation) => operation.type)).toEqual([
      'clearRect',
      'fill',
    ]);
    expect(fillsOf(fixture.canvas.operations)[0]?.clip).toBeNull();
  });

  it('maps colours for display and repaints when the mapping changes', () => {
    const fixture = createFixture();
    addRow(fixture.page, 0);
    fixture.renderer.setViewport(VIEWPORT);
    fixture.renderer.render();
    fixture.canvas.takeOperations();

    fixture.renderer.setColorMap(darkThemeInkColor);
    expect(fixture.renderer.needsRender).toBe(true);
    fixture.renderer.render();

    expect(fillsOf(fixture.canvas.operations).map((fill) => fill.fillStyle)).toEqual(['#e5e5e5ff']);
    fixture.renderer.setColorMap(darkThemeInkColor);
    expect(fixture.renderer.needsRender).toBe(false);
  });

  it('repaints from nothing after the bitmap was resized', () => {
    const fixture = createFixture();
    const id = addRow(fixture.page, 0);
    fixture.renderer.setViewport(VIEWPORT);
    fixture.renderer.render();
    fixture.canvas.takeOperations();

    fixture.surface.resize({ ...CANVAS_SIZE, pixelWidth: 1_200, pixelHeight: 900 });
    expect(fixture.renderer.paintedViewport).toBeNull();
    expect(fixture.renderer.needsRender).toBe(true);
    fixture.renderer.render();

    expect(paintedIds(fixture, fixture.canvas.operations)).toEqual([id]);
    expect(fillsOf(fixture.canvas.operations)[0]?.transform).toEqual([3, 0, 0, 3, 0, 0]);
    expect(fixture.renderer.paintedViewport).toEqual(VIEWPORT);
  });

  it('waits while the canvas has no pixels', () => {
    const fixture = createFixture();
    addRow(fixture.page, 0);
    fixture.surface.resize({ cssWidth: 0, cssHeight: 0, pixelWidth: 0, pixelHeight: 0 });
    fixture.canvas.takeOperations();
    fixture.renderer.setViewport(VIEWPORT);
    expect(fixture.renderer.needsRender).toBe(false);
    expect(fixture.renderer.render()).toBe(false);
    expect(fixture.canvas.operations).toEqual([]);

    fixture.surface.resize(CANVAS_SIZE);
    expect(fixture.renderer.needsRender).toBe(true);
    fixture.renderer.render();
    expect(fillsOf(fixture.canvas.operations)).toHaveLength(1);
  });

  it('ignores a viewport equal to the one it has', () => {
    const fixture = createFixture();
    addRow(fixture.page, 0);
    fixture.renderer.setViewport(VIEWPORT);
    fixture.renderer.render();
    fixture.renderer.setViewport({ ...VIEWPORT });
    expect(fixture.renderer.needsRender).toBe(false);
  });
});

describe('StrokeRenderer time slicing', () => {
  it('spreads a long repaint over frames, in order, clearing once', () => {
    const fixture = createFixture();
    const ids = Array.from({ length: 10 }, (_, row) => addRow(fixture.page, row));
    fixture.canvas.takeOperations();
    fixture.renderer.setViewport(VIEWPORT);
    // Each stroke "takes" 3 ms, so an 8 ms slice paints three.
    fixture.setPaintCostMs(3);

    const perFrame: number[] = [];
    let hasMore = true;
    while (hasMore) {
      const before = fixture.canvas.operationsOf('fill').length;
      hasMore = fixture.renderer.render();
      perFrame.push(fixture.canvas.operationsOf('fill').length - before);
      expect(fixture.renderer.needsRender).toBe(hasMore);
    }

    expect(perFrame).toEqual([3, 3, 3, 1]);
    expect(paintedIds(fixture, fixture.canvas.operations)).toEqual(ids);
    expect(fixture.canvas.operationsOf('clearRect')).toHaveLength(1);
    expect(fixture.canvas.operations[0]?.type).toBe('clearRect');
  });

  it('always paints at least one stroke per frame, however slow', () => {
    const fixture = createFixture();
    for (let row = 0; row < 4; row += 1) {
      addRow(fixture.page, row);
    }
    fixture.renderer.setViewport(VIEWPORT);
    fixture.setPaintCostMs(50);
    expect(renderUntilDone(fixture.renderer)).toBe(4);
  });

  it('holds damage back while strokes are still appearing, then paints it', () => {
    const fixture = createFixture();
    for (let row = 0; row < 6; row += 1) {
      addRow(fixture.page, row);
    }
    fixture.renderer.setViewport(VIEWPORT);
    fixture.setPaintCostMs(3);
    expect(fixture.renderer.render()).toBe(true);
    fixture.canvas.takeOperations();

    const late = addRow(fixture.page, 8);
    expect(fixture.renderer.render()).toBe(false);

    const operations = fixture.canvas.takeOperations();
    const fills = fillsOf(operations);
    expect(fills).toHaveLength(4);
    // The three remaining strokes unclipped, then the late one inside its damage rectangle.
    expect(fills.slice(0, 3).every((fill) => fill.clip === null)).toBe(true);
    expect(fills[3]?.clip).not.toBeNull();
    expect(paintedIds(fixture, operations)[3]).toBe(late);
  });

  it('starts over when the viewport changes during a repaint', () => {
    const fixture = createFixture();
    const ids = Array.from({ length: 5 }, (_, row) => addRow(fixture.page, row));
    fixture.renderer.setViewport(VIEWPORT);
    fixture.setPaintCostMs(3);
    fixture.renderer.render();
    fixture.canvas.takeOperations();

    const panned = { ...VIEWPORT, pageOriginX: 10 };
    fixture.renderer.setViewport(panned);
    renderUntilDone(fixture.renderer);

    expect(fixture.canvas.operations[0]?.type).toBe('clearRect');
    expect(paintedIds(fixture, fixture.canvas.operations)).toEqual(ids);
    expect(fillsOf(fixture.canvas.operations).every((fill) => fill.transform[4] === -20)).toBe(
      true,
    );
    expect(fixture.renderer.paintedViewport).toEqual(panned);
  });

  it('paints a stroke as it is now, not as it was when the repaint began', () => {
    const fixture = createFixture();
    const ids = Array.from({ length: 5 }, (_, row) => addRow(fixture.page, row));
    fixture.renderer.setViewport(VIEWPORT);
    fixture.setPaintCostMs(3);
    fixture.renderer.render();
    fixture.canvas.takeOperations();

    fixture.page.removeElements([ids[3] as ElementId]);
    fixture.scene.hideProvisionally([ids[4] as ElementId]);
    renderUntilDone(fixture.renderer);

    expect(fillsOf(fixture.canvas.operations).filter((fill) => fill.clip === null)).toEqual([]);
    expect(fixture.cache.has(ids[3] as ElementId)).toBe(false);
  });
});

describe('StrokeRenderer damage', () => {
  function paintedFixture(options: Parameters<typeof createFixture>[0] = {}): Fixture {
    const fixture = createFixture(options);
    fixture.renderer.setViewport(VIEWPORT);
    fixture.renderer.render();
    fixture.canvas.takeOperations();
    return fixture;
  }

  it('repaints a new stroke inside its own damage rectangle, snapped outward and padded', () => {
    const fixture = paintedFixture();
    const id = addRow(fixture.page, 0);
    expect(fixture.renderer.needsRender).toBe(true);
    expect(fixture.renderer.render()).toBe(false);

    const bounds = fixture.scene.getStroke(id)?.bounds;
    if (bounds === null || bounds === undefined) {
      throw new Error('Expected a visible stroke');
    }
    const operations = fixture.canvas.takeOperations();
    expect(operations.map((operation) => operation.type)).toEqual(['clearRect', 'fill']);
    const [clear, fill] = operations as [PaintOperationOf<'clearRect'>, PaintOperationOf<'fill'>];

    // Whole pixels, containing the stroke's bounds at 2 pixels per unit, with a pixel to spare.
    const clip = clear.rect;
    for (const value of [clip.x, clip.y, clip.width, clip.height]) {
      expect(Number.isInteger(value)).toBe(true);
    }
    const boundsInPixels: Rect = {
      x: bounds.x * 2,
      y: bounds.y * 2,
      width: bounds.width * 2,
      height: bounds.height * 2,
    };
    expect(rectContainsRect(clip, boundsInPixels)).toBe(true);
    expect(boundsInPixels.x - clip.x).toBeGreaterThanOrEqual(1);
    expect(boundsInPixels.x - clip.x).toBeLessThan(2);
    expect(clear).toMatchObject({ transform: [1, 0, 0, 1, 0, 0], clip });
    expect(fill).toMatchObject({ clip, transform: [2, 0, 0, 2, 0, 0], fillStyle: PEN_STYLE.color });
    expect(paintedIds(fixture, operations)).toEqual([id]);
    expect(fixture.canvas.context.saveDepth).toBe(0);
    expect(fixture.renderer.needsRender).toBe(false);
  });

  it('repaints everything that reaches into the damage, in paint order, and nothing else', () => {
    const fixture = paintedFixture();
    const under = fixture.page.addStroke(lineStroke({ x: 50, y: 10 }, { x: 50, y: 200 }));
    const far = addRow(fixture.page, 12, 300, 380);
    fixture.renderer.render();
    fixture.canvas.takeOperations();

    const crossing = fixture.page.addStroke(lineStroke({ x: 10, y: 100 }, { x: 200, y: 100 }));
    fixture.renderer.render();

    const operations = fixture.canvas.takeOperations();
    expect(paintedIds(fixture, operations)).toEqual([under, crossing]);
    expect(paintedIds(fixture, operations)).not.toContain(far);
  });

  it('repaints a neighbour that only reaches into the pixels added by snapping and padding', () => {
    const fixture = paintedFixture();
    // The stroke's ink starts just right of x = 40, where the damage below ends.
    const neighbour = fixture.page.addStroke(
      lineStroke({ x: 41.4, y: 20 }, { x: 90, y: 20 }, 5, { style: { ...PEN_STYLE, width: 2 } }),
    );
    fixture.renderer.render();
    fixture.canvas.takeOperations();
    const left = fixture.scene.getStroke(neighbour)?.bounds?.x ?? 0;
    expect(left).toBeGreaterThan(40);
    expect(left).toBeLessThan(40.5);

    fixture.renderer.invalidate({ x: 30, y: 10, width: 10, height: 20 });
    fixture.renderer.render();

    // Pixels 59 … 81 are cleared; the neighbour begins inside the last of them.
    expect(paintedIds(fixture, fixture.canvas.operations)).toEqual([neighbour]);
  });

  it('repaints large damage in one go when there is no buffer to repaint off screen', () => {
    const fixture = paintedFixture();
    const ids = Array.from({ length: 7 }, (_, row) => addRow(fixture.page, row));
    fixture.renderer.render();
    fixture.canvas.takeOperations();
    fixture.setPaintCostMs(3);

    fixture.renderer.invalidate({ x: 0, y: 0, width: 400, height: 200 });
    expect(fixture.renderer.render()).toBe(false);

    const operations = fixture.canvas.takeOperations();
    expect(operations[0]).toMatchObject({
      type: 'clearRect',
      rect: { x: 0, y: 0, width: 800, height: 401 },
    });
    expect(paintedIds(fixture, operations)).toEqual(ids);
    expect(fillsOf(operations).every((fill) => fill.clip !== null)).toBe(true);
  });

  it('clears where a stroke was and repaints its neighbours when it is removed or hidden', () => {
    const fixture = paintedFixture();
    const kept = fixture.page.addStroke(lineStroke({ x: 50, y: 10 }, { x: 50, y: 200 }));
    const erased = fixture.page.addStroke(lineStroke({ x: 10, y: 100 }, { x: 200, y: 100 }));
    fixture.renderer.render();
    fixture.canvas.takeOperations();

    fixture.scene.hideProvisionally([erased]);
    fixture.renderer.render();
    let operations = fixture.canvas.takeOperations();
    expect(operations.map((operation) => operation.type)).toEqual(['clearRect', 'fill']);
    expect(paintedIds(fixture, operations)).toEqual([kept]);

    fixture.scene.clearProvisional();
    fixture.renderer.render();
    expect(paintedIds(fixture, fixture.canvas.takeOperations())).toEqual([kept, erased]);

    fixture.page.removeElements([erased]);
    expect(fixture.cache.has(erased)).toBe(false);
    fixture.renderer.render();
    operations = fixture.canvas.takeOperations();
    expect(paintedIds(fixture, operations)).toEqual([kept]);
  });

  it('repaints a moved stroke where it was and where it is, as two small rectangles', () => {
    const fixture = paintedFixture();
    const id = addRow(fixture.page, 0, 20, 60);
    fixture.renderer.render();
    fixture.canvas.takeOperations();

    fixture.page.transformElements([id], translationAffine(250, 200));
    fixture.renderer.render();

    const operations = fixture.canvas.takeOperations();
    const clears = operations.filter(
      (operation): operation is PaintOperationOf<'clearRect'> => operation.type === 'clearRect',
    );
    expect(clears).toHaveLength(2);
    expect(clears[0]?.rect.x).toBeLessThan(100);
    expect(clears[1]?.rect.x).toBeGreaterThan(500);
    // The stroke is only painted where it now is.
    expect(fillsOf(operations)).toHaveLength(1);
    expect(fillsOf(operations)[0]?.clip).toEqual(clears[1]?.rect);
  });

  it('ignores damage on the other layer and off the canvas', () => {
    const fixture = paintedFixture();
    fixture.page.addStroke(
      lineStroke({ x: 20, y: 30 }, { x: 120, y: 30 }, 5, { style: HIGHLIGHTER_STYLE }),
    );
    expect(fixture.renderer.needsRender).toBe(false);
    fixture.page.addStroke(lineStroke({ x: 5_000, y: 20 }, { x: 5_100, y: 20 }));
    fixture.renderer.render();
    expect(fixture.canvas.operations).toEqual([]);
  });

  it('repaints a rectangle the controller invalidates', () => {
    const fixture = paintedFixture();
    const id = addRow(fixture.page, 0);
    fixture.renderer.render();
    fixture.canvas.takeOperations();

    fixture.renderer.invalidate({ x: 30, y: 10, width: 10, height: 20 });
    fixture.renderer.render();
    const operations = fixture.canvas.takeOperations();
    expect(operations[0]).toMatchObject({
      type: 'clearRect',
      rect: { x: 59, y: 19, width: 22, height: 42 },
    });
    expect(paintedIds(fixture, operations)).toEqual([id]);

    fixture.renderer.invalidate();
    fixture.renderer.render();
    expect(fixture.canvas.operations[0]).toMatchObject({
      type: 'clearRect',
      rect: { x: 0, y: 0, width: 800, height: 600 },
    });
  });

  it('paints damage in the coordinates of the bitmap on screen while the viewport moves', () => {
    const fixture = paintedFixture();
    // The controller pans with a CSS transform and has not told the renderer yet.
    const id = addRow(fixture.page, 0);
    fixture.renderer.render();
    expect(fillsOf(fixture.canvas.operations)[0]?.transform).toEqual([2, 0, 0, 2, 0, 0]);
    expect(paintedIds(fixture, fixture.canvas.operations)).toEqual([id]);
    expect(fixture.renderer.paintedViewport).toEqual(VIEWPORT);
  });

  it('stops following the scene once destroyed', () => {
    const fixture = paintedFixture();
    fixture.renderer.destroy();
    addRow(fixture.page, 0);
    expect(fixture.renderer.needsRender).toBe(false);
    expect(fixture.renderer.render()).toBe(false);
    expect(fixture.canvas.operations).toEqual([]);
    fixture.renderer.destroy();
  });
});

describe('StrokeRenderer with a back buffer', () => {
  const ZOOMED: Viewport = { ...VIEWPORT, zoom: 2 };

  function paintedFixture(rowCount: number): { fixture: Fixture; ids: ElementId[] } {
    const fixture = createFixture({ hasBackBuffer: true });
    const ids = Array.from({ length: rowCount }, (_, row) => addRow(fixture.page, row));
    fixture.renderer.setViewport(VIEWPORT);
    fixture.renderer.render();
    fixture.canvas.takeOperations();
    return { fixture, ids };
  }

  it('paints the first frame straight onto the canvas', () => {
    const { fixture } = paintedFixture(3);
    expect(fixture.backCanvas.operationsOf('fill')).toEqual([]);
    expect(fixture.renderer.paintedViewport).toEqual(VIEWPORT);
  });

  it('repaints off screen and shows the result all at once', () => {
    const { fixture, ids } = paintedFixture(7);
    fixture.backCanvas.takeOperations();
    fixture.renderer.setViewport(ZOOMED);
    fixture.setPaintCostMs(3);

    expect(fixture.renderer.render()).toBe(true);
    expect(fixture.renderer.render()).toBe(true);
    // Two frames in, the canvas still shows the old bitmap, untouched.
    expect(fixture.canvas.operations).toEqual([]);
    expect(fixture.renderer.paintedViewport).toEqual(VIEWPORT);
    expect([fixture.backCanvas.width, fixture.backCanvas.height]).toEqual([800, 600]);

    expect(fixture.renderer.render()).toBe(false);

    expect(fillsOf(fixture.backCanvas.operations)).toHaveLength(7);
    expect(paintedIds(fixture, fixture.backCanvas.operations)).toEqual(ids);
    expect(fillsOf(fixture.backCanvas.operations).every((fill) => fill.transform[0] === 4)).toBe(
      true,
    );
    expect(fixture.canvas.operations).toEqual([
      {
        type: 'clearRect',
        rect: { x: 0, y: 0, width: 800, height: 600 },
        transform: [1, 0, 0, 1, 0, 0],
        clip: null,
        globalAlpha: 1,
      },
      {
        type: 'drawImage',
        image: fixture.backCanvas,
        x: 0,
        y: 0,
        transform: [1, 0, 0, 1, 0, 0],
        clip: null,
        globalAlpha: 1,
      },
    ]);
    expect(fixture.renderer.paintedViewport).toEqual(ZOOMED);
    // The buffer only holds memory while a repaint is in progress.
    expect([fixture.backCanvas.width, fixture.backCanvas.height]).toEqual([0, 0]);
    expect(fixture.renderer.needsRender).toBe(false);
  });

  it('keeps the old bitmap current during the repaint and repeats the damage after it', () => {
    const { fixture } = paintedFixture(7);
    fixture.renderer.setViewport(ZOOMED);
    fixture.setPaintCostMs(3);
    fixture.renderer.render();

    // A stroke is committed mid-repaint: it must show at once, on the bitmap that is on screen.
    const late = fixture.page.addStroke(lineStroke({ x: 150, y: 20 }, { x: 180, y: 20 }));
    expect(fixture.renderer.render()).toBe(true);
    const during = fixture.canvas.takeOperations();
    expect(during.map((operation) => operation.type)).toEqual(['clearRect', 'fill']);
    expect(fillsOf(during)[0]?.transform).toEqual([2, 0, 0, 2, 0, 0]);
    expect(paintedIds(fixture, during)).toEqual([late]);

    expect(fixture.renderer.render()).toBe(false);
    const after = fixture.canvas.takeOperations();
    expect(after.map((operation) => operation.type)).toEqual([
      'clearRect',
      'drawImage',
      'clearRect',
      'fill',
    ]);
    // Painted again on the new bitmap, in the new viewport, clipped to its damage.
    expect(fillsOf(after)[0]?.transform).toEqual([4, 0, 0, 4, 0, 0]);
    expect(fillsOf(after)[0]?.clip).not.toBeNull();
    expect(paintedIds(fixture, after)).toEqual([late]);
  });

  it('abandons the buffer when the viewport changes again', () => {
    const { fixture, ids } = paintedFixture(7);
    fixture.renderer.setViewport(ZOOMED);
    fixture.setPaintCostMs(3);
    fixture.renderer.render();
    fixture.backCanvas.takeOperations();

    const further: Viewport = { ...VIEWPORT, zoom: 1.5 };
    fixture.renderer.setViewport(further);
    expect([fixture.backCanvas.width, fixture.backCanvas.height]).toEqual([0, 0]);
    renderUntilDone(fixture.renderer);

    expect(paintedIds(fixture, fixture.backCanvas.operations)).toEqual(ids);
    expect(fixture.canvas.operationsOf('drawImage')).toHaveLength(1);
    expect(fixture.renderer.paintedViewport).toEqual(further);
  });

  it('turns damage over most of the canvas into a sliced repaint', () => {
    const { fixture } = paintedFixture(7);
    fixture.backCanvas.takeOperations();
    fixture.setPaintCostMs(3);

    fixture.renderer.invalidate({ x: 0, y: 0, width: 400, height: 200 });
    expect(fixture.renderer.render()).toBe(true);
    expect(fixture.canvas.operations).toEqual([]);
    renderUntilDone(fixture.renderer);

    expect(fillsOf(fixture.backCanvas.operations)).toHaveLength(7);
    expect(fixture.canvas.operations.map((operation) => operation.type)).toEqual([
      'clearRect',
      'drawImage',
    ]);
  });

  it('repaints small damage directly, without the buffer', () => {
    const { fixture, ids } = paintedFixture(3);
    fixture.backCanvas.takeOperations();
    fixture.page.setStrokeStyle([ids[1] as ElementId], { color: '#ff0000ff' });
    expect(fixture.renderer.render()).toBe(false);
    expect(fixture.backCanvas.operations).toEqual([]);
    expect(fillsOf(fixture.canvas.operations).map((fill) => fill.fillStyle)).toContain('#ff0000ff');
  });
});
