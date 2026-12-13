import type { CutInterval, Point, Stroke, StrokeSamplePoint, StrokeSamples } from '@inkleaf/core';
import {
  applyAffine,
  composeAffine,
  HIGHLIGHTER_BRUSH,
  normalizeCuts,
  PEN_BRUSH,
  rotationAffine,
  sampleAt,
  scalingAffine,
  strokeSamplesFromPoints,
  translationAffine,
  visibleIntervals,
} from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import type { SeededRandom } from '../testing/seeded-random';
import { createSeededRandom } from '../testing/seeded-random';
import { brushHalfWidths } from './brush';
import { eraseIntervals, eraseSampleIntervals } from './erase-intervals';
import { flattenPathCommands, isPointInFilledPath, RecordingPathSink } from './path-sink';
import { distanceToPolyline } from './polyline';
import { addCapsulesToPath, strokeCapsules, strokeGeometry } from './stroke-shape';

function inkPolygons(
  samples: StrokeSamples,
  halfWidths: Float32Array,
  cuts: readonly CutInterval[],
): Point[][] {
  const sink = new RecordingPathSink();
  addCapsulesToPath(
    sink,
    strokeCapsules(samples, halfWidths, visibleIntervals(samples.count, cuts)),
  );
  return flattenPathCommands(sink.commands, Math.PI / 96);
}

function halfWidthAt(halfWidths: Float32Array, parameter: number): number {
  const index = Math.min(halfWidths.length - 2, Math.floor(parameter));
  const start = halfWidths[index] ?? 0;
  const end = halfWidths[index + 1] ?? start;
  return start + (end - start) * (parameter - index);
}

function randomTrace(random: SeededRandom, count: number): StrokeSamples {
  const points: StrokeSamplePoint[] = [];
  let x = random.between(-40, 40);
  let y = random.between(-40, 40);
  let heading = random.between(0, 2 * Math.PI);
  let pressure = random.between(0.2, 0.8);
  for (let index = 0; index < count; index += 1) {
    points.push({ x, y, pressure });
    heading += random.gaussian(0.8);
    const step = random.chance(0.2) ? random.between(0, 1.5) : random.between(3, 25);
    x += Math.cos(heading) * step;
    y += Math.sin(heading) * step;
    pressure = Math.min(1, Math.max(0, pressure + random.gaussian(0.25)));
  }
  return strokeSamplesFromPoints(points);
}

/** An eraser drag that starts on the trace, so that it always erases something. */
function randomEraserPath(random: SeededRandom, samples: StrokeSamples): Point[] {
  const start = sampleAt(samples, random.between(0, samples.count - 1));
  const path: Point[] = [{ x: start.x + random.gaussian(3), y: start.y + random.gaussian(3) }];
  const pointCount = random.integer(5);
  for (let index = 0; index < pointCount; index += 1) {
    const previous = path[path.length - 1] ?? start;
    path.push({ x: previous.x + random.gaussian(15), y: previous.y + random.gaussian(15) });
  }
  return path;
}

function pointsAround(random: SeededRandom, samples: StrokeSamples, count: number): Point[] {
  return Array.from({ length: count }, () => {
    const place = sampleAt(samples, random.between(0, samples.count - 1));
    return { x: place.x + random.gaussian(7), y: place.y + random.gaussian(7) };
  });
}

function penStroke(points: readonly StrokeSamplePoint[], overrides: Partial<Stroke> = {}): Stroke {
  return {
    style: { layer: 'over-text', brush: PEN_BRUSH, color: '#000000ff', width: 4 },
    samples: strokeSamplesFromPoints(points),
    input: 'pen',
    transform: null,
    cuts: [],
    ...overrides,
  };
}

const LINE: readonly StrokeSamplePoint[] = Array.from({ length: 11 }, (_, index) => ({
  x: index * 10,
  y: 0,
}));
const LINE_SAMPLES = strokeSamplesFromPoints(LINE);
const LINE_HALF_WIDTHS = new Float32Array(11).fill(2);

function expectIntervals(actual: readonly CutInterval[], expected: readonly CutInterval[]): void {
  expect(actual).toHaveLength(expected.length);
  expected.forEach((interval, index) => {
    expect(actual[index]?.from).toBeCloseTo(interval.from, 9);
    expect(actual[index]?.to).toBeCloseTo(interval.to, 9);
  });
}

describe('eraseSampleIntervals', () => {
  it('cuts where the brush disc touches a tapped eraser', () => {
    // Eraser radius 3 + half-width 2: the centreline within 5 of x = 50.
    const cuts = eraseSampleIntervals(LINE_SAMPLES, LINE_HALF_WIDTHS, [{ x: 50, y: 0 }], 3);
    expectIntervals(normalizeCuts(cuts, 11), [{ from: 4.5, to: 5.5 }]);
  });

  it('accounts for the eraser being off the centreline', () => {
    const cuts = eraseSampleIntervals(LINE_SAMPLES, LINE_HALF_WIDTHS, [{ x: 50, y: 3 }], 3);
    expectIntervals(normalizeCuts(cuts, 11), [{ from: 4.6, to: 5.4 }]);
  });

  it('cuts everything a dragged eraser sweeps over', () => {
    const drag = [
      { x: 30, y: -1 },
      { x: 60, y: 1 },
    ];
    const cuts = normalizeCuts(eraseSampleIntervals(LINE_SAMPLES, LINE_HALF_WIDTHS, drag, 3), 11);
    expect(cuts).toHaveLength(1);
    expect(cuts[0]?.from).toBeGreaterThan(2.5);
    expect(cuts[0]?.from).toBeLessThan(2.55);
    expect(cuts[0]?.to).toBeGreaterThan(6.45);
    expect(cuts[0]?.to).toBeLessThan(6.5);
  });

  it('cuts a stroke in two places when the eraser crosses it twice', () => {
    const drag = [
      { x: 20, y: -30 },
      { x: 20, y: 30 },
      { x: 70, y: 30 },
      { x: 70, y: -30 },
    ];
    const cuts = normalizeCuts(eraseSampleIntervals(LINE_SAMPLES, LINE_HALF_WIDTHS, drag, 1), 11);
    expectIntervals(cuts, [
      { from: 1.7, to: 2.3 },
      { from: 6.7, to: 7.3 },
    ]);
  });

  it('reaches further where the stroke is wider', () => {
    const halfWidths = Float32Array.from(LINE, (_, index) => index);
    const cuts = normalizeCuts(
      eraseSampleIntervals(LINE_SAMPLES, halfWidths, [{ x: 50, y: 0 }], 1),
      11,
    );
    // |10t − 50| ≤ 1 + t, with half-width t at parameter t.
    expectIntervals(cuts, [{ from: 49 / 11, to: 51 / 9 }]);
  });

  it('misses a stroke the eraser does not reach', () => {
    expect(eraseSampleIntervals(LINE_SAMPLES, LINE_HALF_WIDTHS, [{ x: 50, y: 5.01 }], 3)).toEqual(
      [],
    );
    expect(eraseSampleIntervals(LINE_SAMPLES, LINE_HALF_WIDTHS, [{ x: 500, y: 0 }], 3)).toEqual([]);
    expect(eraseSampleIntervals(LINE_SAMPLES, LINE_HALF_WIDTHS, [], 3)).toEqual([]);
    expect(eraseSampleIntervals(LINE_SAMPLES, LINE_HALF_WIDTHS, [{ x: 50, y: 0 }], -1)).toEqual([]);
  });

  it('erases a dot whole, as [0, 0], when the eraser touches it', () => {
    const dot = strokeSamplesFromPoints([{ x: 5, y: 5 }]);
    const halfWidths = new Float32Array([2]);
    expect(eraseSampleIntervals(dot, halfWidths, [{ x: 9, y: 5 }], 2)).toEqual([
      { from: 0, to: 0 },
    ]);
    expect(eraseSampleIntervals(dot, halfWidths, [{ x: 9.1, y: 5 }], 2)).toEqual([]);
    const drag = [
      { x: 0, y: 8 },
      { x: 10, y: 8 },
    ];
    expect(eraseSampleIntervals(dot, halfWidths, drag, 1)).toEqual([{ from: 0, to: 0 }]);
  });

  it('cuts exactly the parameters whose brush disc reaches the eraser, on random traces', () => {
    const random = createSeededRandom(51);
    let cutCount = 0;
    let keptCount = 0;
    for (let round = 0; round < 150; round += 1) {
      const samples = randomTrace(random, 12);
      const halfWidths = brushHalfWidths(PEN_BRUSH, samples, random.between(2, 14), 'pen');
      const eraserPath = randomEraserPath(random, samples);
      const eraserRadius = random.between(1, 12);
      const cuts = normalizeCuts(
        eraseSampleIntervals(samples, halfWidths, eraserPath, eraserRadius),
        samples.count,
      );
      for (let step = 0; step <= 440; step += 1) {
        const parameter = (step / 440) * (samples.count - 1);
        const reach = eraserRadius + halfWidthAt(halfWidths, parameter);
        const gap = distanceToPolyline(sampleAt(samples, parameter), eraserPath) - reach;
        if (Math.abs(gap) < 1e-3) {
          continue;
        }
        const isCut = cuts.some((cut) => parameter >= cut.from && parameter <= cut.to);
        // `normalizeCuts` swallows visible slivers shorter than a thousandth of a segment.
        const isNearCutEnd = cuts.some(
          (cut) => Math.abs(parameter - cut.from) < 2e-3 || Math.abs(parameter - cut.to) < 2e-3,
        );
        if (!isNearCutEnd) {
          expect(isCut, `round ${round}, parameter ${parameter}, gap ${gap}`).toBe(gap < 0);
          cutCount += isCut ? 1 : 0;
          keptCount += isCut ? 0 : 1;
        }
      }
    }
    expect(cutCount).toBeGreaterThan(5000);
    expect(keptCount).toBeGreaterThan(5000);
  });

  it('leaves the erased region empty of ink and the rest untouched, on random traces', () => {
    const random = createSeededRandom(52);
    let emptied = 0;
    let untouched = 0;
    for (let round = 0; round < 80; round += 1) {
      const samples = randomTrace(random, 12);
      const halfWidths = brushHalfWidths(PEN_BRUSH, samples, random.between(2, 14), 'pen');
      const widest = Math.max(...halfWidths);
      const eraserPath = randomEraserPath(random, samples);
      const eraserRadius = random.between(1, 12);
      const cuts = normalizeCuts(
        eraseSampleIntervals(samples, halfWidths, eraserPath, eraserRadius),
        samples.count,
      );
      const before = inkPolygons(samples, halfWidths, []);
      const after = inkPolygons(samples, halfWidths, cuts);

      for (const point of pointsAround(random, samples, 250)) {
        const distanceToEraser = distanceToPolyline(point, eraserPath);
        const wasInk = isPointInFilledPath(point, before);
        const isInk = isPointInFilledPath(point, after);
        // Erasing never adds ink.
        expect(isInk && !wasInk).toBe(false);
        if (distanceToEraser < eraserRadius - 0.02) {
          expect(isInk, `round ${round}: ink left under the eraser`).toBe(false);
          emptied += wasInk ? 1 : 0;
        } else if (wasInk && distanceToEraser > eraserRadius + 2 * widest + 0.02) {
          expect(isInk, `round ${round}: ink removed away from the eraser`).toBe(true);
          untouched += 1;
        }
      }
    }
    expect(emptied).toBeGreaterThan(1000);
    expect(untouched).toBeGreaterThan(1000);
  });
});

describe('eraseIntervals', () => {
  it('returns canonical cuts for a stroke, using its brush', () => {
    const stroke = penStroke(LINE, {
      style: { layer: 'under-text', brush: HIGHLIGHTER_BRUSH, color: '#ffff0080', width: 4 },
    });
    expectIntervals(eraseIntervals(stroke, [{ x: 50, y: 0 }], 3), [{ from: 4.5, to: 5.5 }]);
  });

  it('merges what a wiggling eraser path erases into sorted, disjoint intervals', () => {
    const stroke = penStroke(LINE);
    const path = [
      { x: 30, y: 0 },
      { x: 34, y: 1 },
      { x: 31, y: -1 },
      { x: 80, y: 40 },
      { x: 80, y: 0 },
    ];
    const cuts = eraseIntervals(stroke, path, 2, LINE_HALF_WIDTHS);
    expect(cuts).toHaveLength(2);
    expect(cuts).toEqual(normalizeCuts(cuts, 11));
    expect(cuts[0]?.from).toBeCloseTo(2.6, 6);
    expect(cuts[1]?.to).toBeCloseTo(8.4, 6);
  });

  it('is empty when the eraser misses, the path is empty, or nothing is left to erase', () => {
    expect(eraseIntervals(penStroke(LINE), [{ x: 50, y: 40 }], 3)).toEqual([]);
    expect(eraseIntervals(penStroke(LINE), [], 3)).toEqual([]);
    const erased = penStroke(LINE, { cuts: [{ from: 0, to: 10 }] });
    expect(eraseIntervals(erased, [{ x: 50, y: 0 }], 3)).toEqual([]);
  });

  it('covers only ink that is still visible', () => {
    const stroke = penStroke(LINE, { cuts: [{ from: 4.8, to: 5.2 }] });
    expectIntervals(eraseIntervals(stroke, [{ x: 50, y: 0 }], 3, LINE_HALF_WIDTHS), [
      { from: 4.5, to: 4.8 },
      { from: 5.2, to: 5.5 },
    ]);
    const alreadyGone = penStroke(LINE, { cuts: [{ from: 4, to: 6 }] });
    expect(eraseIntervals(alreadyGone, [{ x: 50, y: 0 }], 3, LINE_HALF_WIDTHS)).toEqual([]);
  });

  it('erases a dot once', () => {
    const dot = penStroke([{ x: 5, y: 5, pressure: 0.5 }]);
    expect(eraseIntervals(dot, [{ x: 6, y: 5 }], 2)).toEqual([{ from: 0, to: 0 }]);
    const erasedDot = { ...dot, cuts: [{ from: 0, to: 0 }] };
    expect(eraseIntervals(erasedDot, [{ x: 6, y: 5 }], 2)).toEqual([]);
  });

  it('works in page space for a moved, turned and scaled stroke', () => {
    const transform = composeAffine(
      translationAffine(200, 100),
      composeAffine(rotationAffine(Math.PI / 2), scalingAffine(2, 2)),
    );
    const stroke = penStroke(LINE, { transform });
    // Sample parameter 5 is at local (50, 0); the half-width 2 becomes 4 on the page.
    const onPage = applyAffine(transform, { x: 50, y: 0 });
    expect(onPage.x).toBeCloseTo(200, 9);
    expect(onPage.y).toBeCloseTo(200, 9);
    // Reach on the page is 6 + 4 = 10 units, which is half a segment of 20.
    expectIntervals(eraseIntervals(stroke, [onPage], 6, LINE_HALF_WIDTHS), [
      { from: 4.5, to: 5.5 },
    ]);
    expect(eraseIntervals(stroke, [{ x: 50, y: 0 }], 6, LINE_HALF_WIDTHS)).toEqual([]);
  });

  it('agrees with the page-space computation for any transform, similarity or not', () => {
    const random = createSeededRandom(53);
    for (let round = 0; round < 60; round += 1) {
      const samples = randomTrace(random, 10);
      const isSimilarity = random.chance(0.5);
      const scaleX = random.between(0.4, 2.5);
      const transform = composeAffine(
        translationAffine(random.between(-100, 100), random.between(-100, 100)),
        composeAffine(
          rotationAffine(random.between(0, 2 * Math.PI)),
          scalingAffine(
            random.chance(0.2) ? -scaleX : scaleX,
            isSimilarity ? scaleX : random.between(0.4, 2.5),
          ),
        ),
      );
      const stroke: Stroke = {
        style: { layer: 'over-text', brush: PEN_BRUSH, color: '#000000ff', width: 6 },
        samples,
        input: 'pen',
        transform,
        cuts: [],
      };
      const geometry = strokeGeometry(stroke);
      const eraserPath = randomEraserPath(random, geometry.samples);
      const eraserRadius = random.between(2, 10);
      const expected = normalizeCuts(
        eraseSampleIntervals(geometry.samples, geometry.halfWidths, eraserPath, eraserRadius),
        samples.count,
      );
      const actual = eraseIntervals(stroke, eraserPath, eraserRadius);
      expect(actual).toHaveLength(expected.length);
      expected.forEach((interval, index) => {
        expect(actual[index]?.from).toBeCloseTo(interval.from, 2);
        expect(actual[index]?.to).toBeCloseTo(interval.to, 2);
      });
    }
  });
});
