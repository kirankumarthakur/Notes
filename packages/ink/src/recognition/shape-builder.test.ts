import type { Point, StrokeSamples } from '@inkleaf/core';
import { PEN_BRUSH, visibleIntervals } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import { brushHalfWidths, PEN_NOMINAL_PRESSURE } from '../geometry/brush';
import { flattenPathCommands, isPointInFilledPath, RecordingPathSink } from '../geometry/path-sink';
import { samplePoints } from '../geometry/polyline';
import { addCapsulesToPath, strokeCapsules } from '../geometry/stroke-shape';
import { buildShapeSamples } from './shape-builder';
import type { RecognizedShape } from './shape-recognizer';
import { recognizeShape } from './shape-recognizer';

function maxSpacing(points: readonly Point[]): number {
  let spacing = 0;
  for (let index = 1; index < points.length; index += 1) {
    const previous = points[index - 1];
    const current = points[index];
    if (previous !== undefined && current !== undefined) {
      spacing = Math.max(spacing, Math.hypot(current.x - previous.x, current.y - previous.y));
    }
  }
  return spacing;
}

function expectContainsPoint(points: readonly Point[], expected: Point): void {
  const nearest = Math.min(
    ...points.map((point) => Math.hypot(point.x - expected.x, point.y - expected.y)),
  );
  expect(nearest).toBeLessThan(1e-3);
}

function expectClosedExactly(samples: StrokeSamples): void {
  const last = samples.count - 1;
  expect(samples.positions[last * 2]).toBe(samples.positions[0]);
  expect(samples.positions[last * 2 + 1]).toBe(samples.positions[1]);
}

function inkTester(samples: StrokeSamples, width: number): (point: Point) => boolean {
  const halfWidths = brushHalfWidths(PEN_BRUSH, samples, width, 'pen');
  const sink = new RecordingPathSink();
  addCapsulesToPath(sink, strokeCapsules(samples, halfWidths, visibleIntervals(samples.count, [])));
  const polygons = flattenPathCommands(sink.commands);
  return (point) => isPointInFilledPath(point, polygons);
}

const LINE: RecognizedShape = { kind: 'line', start: { x: 10, y: 20 }, end: { x: 110, y: 95 } };
const ARROW: RecognizedShape = {
  kind: 'arrow',
  start: { x: 0, y: 0 },
  end: { x: 200, y: 0 },
  headLength: 40,
};
const RECTANGLE: RecognizedShape = {
  kind: 'rectangle',
  center: { x: 100, y: 100 },
  width: 120,
  height: 60,
  angleRadians: 0,
};
const TILTED_RECTANGLE: RecognizedShape = { ...RECTANGLE, angleRadians: 0.5 };
const ELLIPSE: RecognizedShape = {
  kind: 'ellipse',
  center: { x: 300, y: 200 },
  radiusX: 90,
  radiusY: 40,
  angleRadians: 0,
};
const TILTED_ELLIPSE: RecognizedShape = { ...ELLIPSE, angleRadians: -0.6 };
const TRIANGLE: RecognizedShape = {
  kind: 'triangle',
  corners: [
    { x: 0, y: 100 },
    { x: 160, y: 110 },
    { x: 70, y: -20 },
  ],
};

describe('buildShapeSamples', () => {
  it('gives every sample the same pressure and records no time or tilt', () => {
    for (const shape of [LINE, ARROW, RECTANGLE, ELLIPSE, TRIANGLE]) {
      const samples = buildShapeSamples(shape);
      expect(samples.timesMs).toBeNull();
      expect(samples.tiltsDegrees).toBeNull();
      expect(samples.pressures).toHaveLength(samples.count);
      expect(new Set(samples.pressures)).toEqual(new Set([Math.fround(PEN_NOMINAL_PRESSURE)]));
    }
  });

  it('draws at exactly the nominal width, with no taper at the ends', () => {
    const samples = buildShapeSamples(LINE);
    const halfWidths = brushHalfWidths(PEN_BRUSH, samples, 6, 'pen');
    for (const halfWidth of halfWidths) {
      expect(halfWidth).toBeCloseTo(3, 5);
    }
  });

  it('uses the pressure and the spacing it is given', () => {
    const samples = buildShapeSamples(LINE, { pressure: 0.8, spacing: 50 });
    expect([...(samples.pressures ?? [])]).toEqual(Array(samples.count).fill(Math.fround(0.8)));
    expect(samples.count).toBe(4);
    expect(buildShapeSamples(LINE, { pressure: 7 }).pressures?.[0]).toBe(1);
  });

  it('rejects a spacing that is not positive', () => {
    expect(() => buildShapeSamples(LINE, { spacing: 0 })).toThrow(RangeError);
    expect(() => buildShapeSamples(LINE, { spacing: Number.NaN })).toThrow(RangeError);
  });

  it('builds a line from its start to its end, evenly sampled', () => {
    const points = samplePoints(buildShapeSamples(LINE));
    expect(points[0]).toEqual({ x: 10, y: 20 });
    expect(points[points.length - 1]).toEqual({ x: 110, y: 95 });
    expect(maxSpacing(points)).toBeLessThanOrEqual(4 + 1e-3);
    expect(points.length).toBe(33);
  });

  it('builds an arrow as one stroke: shaft, a barb, back through the tip, the other barb', () => {
    const points = samplePoints(buildShapeSamples(ARROW));
    expect(points[0]).toEqual({ x: 0, y: 0 });
    const barbX = 200 - 40 * Math.cos((28 * Math.PI) / 180);
    const barbY = 40 * Math.sin((28 * Math.PI) / 180);
    expectContainsPoint(points, { x: barbX, y: barbY });
    expectContainsPoint(points, { x: barbX, y: -barbY });
    const last = points[points.length - 1] ?? { x: 0, y: 0 };
    expect(last.x).toBeCloseTo(barbX, 3);
    expect(Math.abs(last.y)).toBeCloseTo(barbY, 3);
    // The tip is visited twice.
    expect(points.filter((point) => point.x === 200 && point.y === 0)).toHaveLength(2);
    expect(maxSpacing(points)).toBeLessThanOrEqual(4 + 1e-3);
  });

  it('never makes an arrow head longer than half its shaft', () => {
    const points = samplePoints(buildShapeSamples({ ...ARROW, headLength: 500 }));
    for (const point of points) {
      expect(point.x).toBeGreaterThanOrEqual(-1e-6);
      expect(Math.abs(point.y)).toBeLessThanOrEqual(100 * Math.sin((28 * Math.PI) / 180) + 1e-3);
    }
  });

  it('builds a rectangle through its four corners and closes it exactly', () => {
    const samples = buildShapeSamples(RECTANGLE);
    const points = samplePoints(samples);
    for (const corner of [
      { x: 40, y: 70 },
      { x: 160, y: 70 },
      { x: 160, y: 130 },
      { x: 40, y: 130 },
    ]) {
      expectContainsPoint(points, corner);
    }
    expectClosedExactly(samples);
    expect(maxSpacing(points)).toBeLessThanOrEqual(4 + 1e-3);
  });

  it('builds a triangle through its corners and closes it exactly', () => {
    const samples = buildShapeSamples(TRIANGLE);
    const points = samplePoints(samples);
    for (const corner of TRIANGLE.kind === 'triangle' ? TRIANGLE.corners : []) {
      expectContainsPoint(points, corner);
    }
    expectClosedExactly(samples);
  });

  it('builds an ellipse on its outline, finely enough to look round, and closes it exactly', () => {
    for (const shape of [ELLIPSE, TILTED_ELLIPSE]) {
      if (shape.kind !== 'ellipse') {
        throw new Error('not an ellipse');
      }
      const samples = buildShapeSamples(shape);
      const cos = Math.cos(shape.angleRadians);
      const sin = Math.sin(shape.angleRadians);
      for (const point of samplePoints(samples)) {
        const localX = (point.x - shape.center.x) * cos + (point.y - shape.center.y) * sin;
        const localY = (point.y - shape.center.y) * cos - (point.x - shape.center.x) * sin;
        expect(Math.hypot(localX / shape.radiusX, localY / shape.radiusY)).toBeCloseTo(1, 4);
      }
      expectClosedExactly(samples);
      // Chords of a 90-unit radius that stay within 0.02 units of the arc span about 2.4°.
      expect(samples.count).toBeGreaterThan(140);
      expect(samples.count).toBeLessThan(170);
    }
    const tiny = buildShapeSamples({ ...ELLIPSE, radiusX: 0.5, radiusY: 0.5 });
    expect(tiny.count).toBe(25);
    const huge = buildShapeSamples({ ...ELLIPSE, radiusX: 40000, radiusY: 30000 });
    expect(huge.count).toBe(721);
  });

  it('leaves no notch where a closed shape closes', () => {
    const width = 8;
    const rectangle = inkTester(buildShapeSamples(RECTANGLE), width);
    // Just inside the round outer edge of the corner the outline starts and ends on.
    const reach = (width / 2 - 0.1) / Math.SQRT2;
    expect(rectangle({ x: 40 - reach, y: 70 - reach })).toBe(true);
    expect(rectangle({ x: 40 - width, y: 70 - width })).toBe(false);

    const ellipse = inkTester(buildShapeSamples(ELLIPSE), width);
    // The outline starts and ends at the rightmost point of the ellipse.
    for (const offsetY of [-1.5, -0.5, 0, 0.5, 1.5]) {
      expect(ellipse({ x: 390 + width / 2 - 0.2, y: 200 + offsetY })).toBe(true);
      expect(ellipse({ x: 390 - width / 2 + 0.2, y: 200 + offsetY })).toBe(true);
    }
  });

  it('builds shapes the recogniser reads back as themselves', () => {
    for (const shape of [
      LINE,
      ARROW,
      RECTANGLE,
      TILTED_RECTANGLE,
      ELLIPSE,
      TILTED_ELLIPSE,
      TRIANGLE,
    ]) {
      const recognised = recognizeShape(buildShapeSamples(shape), { holdRadius: 0 });
      expect(recognised?.kind).toBe(shape.kind);
      if (shape.kind === 'rectangle' && recognised?.kind === 'rectangle') {
        expect(recognised.width).toBeCloseTo(shape.width, 0);
        expect(recognised.height).toBeCloseTo(shape.height, 0);
        expect(recognised.angleRadians).toBeCloseTo(shape.angleRadians, 2);
      }
      if (shape.kind === 'ellipse' && recognised?.kind === 'ellipse') {
        expect(recognised.radiusX).toBeCloseTo(shape.radiusX, 0);
        expect(recognised.radiusY).toBeCloseTo(shape.radiusY, 0);
        expect(recognised.angleRadians).toBeCloseTo(shape.angleRadians, 2);
      }
      if (shape.kind === 'arrow' && recognised?.kind === 'arrow') {
        expect(recognised.end).toEqual(shape.end);
        expect(recognised.headLength).toBeCloseTo(shape.headLength, 3);
      }
    }
  });
});
