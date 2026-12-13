import type { CutInterval, Point, Stroke, StrokeSamplePoint, StrokeSamples } from '@inkleaf/core';
import {
  composeAffine,
  normalizeCuts,
  PEN_BRUSH,
  rotationAffine,
  scalingAffine,
  strokeSamplesFromPoints,
  translationAffine,
  visibleIntervals,
} from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import type { SeededRandom } from '../testing/seeded-random';
import { createSeededRandom } from '../testing/seeded-random';
import { brushHalfWidths } from './brush';
import { flattenPathCommands, isPointInFilledPath, RecordingPathSink } from './path-sink';
import { signedPolygonArea } from './polyline';
import type { Capsule } from './stroke-shape';
import {
  addCapsulesToPath,
  addCapsuleToPath,
  buildStrokePath,
  segmentCapsule,
  strokeCapsules,
  strokeGeometry,
} from './stroke-shape';

const SWEEP_STEPS = 64;
/**
 * Query points closer than this to the outline are skipped: the path is compared as a polygon
 * with its arcs flattened, which is that inexact.
 */
const BOUNDARY_TOLERANCE = 0.02;

/**
 * Ground truth by brute force: sweeps a disc along the capsule's axis, its radius interpolated
 * linearly, and reports how deep inside the swept shape `point` is (negative: how far
 * outside). A flat end excludes everything behind the line through its centre.
 */
function sweptDiscMargin(point: Point, capsule: Capsule): number {
  const deltaX = capsule.endX - capsule.startX;
  const deltaY = capsule.endY - capsule.startY;
  const marginAt = (fraction: number): number => {
    const radius = capsule.startRadius + (capsule.endRadius - capsule.startRadius) * fraction;
    const distance = Math.hypot(
      point.x - (capsule.startX + deltaX * fraction),
      point.y - (capsule.startY + deltaY * fraction),
    );
    return radius - distance;
  };
  let bestStep = 0;
  for (let step = 1; step <= SWEEP_STEPS; step += 1) {
    if (marginAt(step / SWEEP_STEPS) > marginAt(bestStep / SWEEP_STEPS)) {
      bestStep = step;
    }
  }
  // Depth is concave along the sweep, so the best disc is next to the best step: home in on it.
  let low = Math.max(0, bestStep - 1) / SWEEP_STEPS;
  let high = Math.min(SWEEP_STEPS, bestStep + 1) / SWEEP_STEPS;
  for (let round = 0; round < 40; round += 1) {
    const lowerThird = low + (high - low) / 3;
    const upperThird = high - (high - low) / 3;
    if (marginAt(lowerThird) < marginAt(upperThird)) {
      low = lowerThird;
    } else {
      high = upperThird;
    }
  }
  let margin = marginAt((low + high) / 2);
  const length = Math.hypot(deltaX, deltaY);
  if (length > 0) {
    const along =
      ((point.x - capsule.startX) * deltaX + (point.y - capsule.startY) * deltaY) / length;
    if (capsule.isStartFlat) {
      margin = Math.min(margin, along);
    }
    if (capsule.isEndFlat) {
      margin = Math.min(margin, length - along);
    }
  }
  return margin;
}

function inkMargin(point: Point, capsules: readonly Capsule[]): number {
  let margin = Number.NEGATIVE_INFINITY;
  for (const capsule of capsules) {
    margin = Math.max(margin, sweptDiscMargin(point, capsule));
  }
  return margin;
}

function pathPolygons(capsules: Iterable<Capsule>): Point[][] {
  const sink = new RecordingPathSink();
  addCapsulesToPath(sink, capsules);
  return flattenPathCommands(sink.commands, Math.PI / 96);
}

/** A wandering trace with noisy pressure; some steps are tiny, so discs swallow each other. */
function randomTrace(random: SeededRandom, count: number): StrokeSamples {
  const points: StrokeSamplePoint[] = [];
  let x = random.between(-50, 50);
  let y = random.between(-50, 50);
  let heading = random.between(0, 2 * Math.PI);
  let pressure = random.between(0.2, 0.8);
  for (let index = 0; index < count; index += 1) {
    points.push({ x, y, pressure, timeMs: index * 8 });
    heading += random.gaussian(0.9);
    const step = random.chance(0.25) ? random.between(0, 1.5) : random.between(2, 30);
    x += Math.cos(heading) * step;
    y += Math.sin(heading) * step;
    pressure = Math.min(1, Math.max(0, pressure + random.gaussian(0.25)));
  }
  return strokeSamplesFromPoints(points);
}

function randomCuts(random: SeededRandom, sampleCount: number): CutInterval[] {
  const cuts: CutInterval[] = [];
  const cutCount = 1 + random.integer(3);
  for (let index = 0; index < cutCount; index += 1) {
    const from = random.between(0, sampleCount - 1);
    // Some cuts end exactly on a sample, the case where a whole capsule is capped.
    const to = random.chance(0.3) ? Math.ceil(from) : from + random.between(0.05, 2.5);
    cuts.push({ from, to });
  }
  return normalizeCuts(cuts, sampleCount);
}

function queryPoints(random: SeededRandom, samples: StrokeSamples, count: number): Point[] {
  const points: Point[] = [];
  for (let index = 0; index < count; index += 1) {
    // Near a random place on the centreline, so that most queries are close to the ink.
    const parameter = random.between(0, samples.count - 1);
    const segment = Math.min(samples.count - 2, Math.floor(parameter));
    const fraction = parameter - segment;
    const startX = samples.positions[segment * 2] ?? 0;
    const startY = samples.positions[segment * 2 + 1] ?? 0;
    const endX = samples.positions[segment * 2 + 2] ?? startX;
    const endY = samples.positions[segment * 2 + 3] ?? startY;
    points.push({
      x: startX + (endX - startX) * fraction + random.gaussian(8),
      y: startY + (endY - startY) * fraction + random.gaussian(8),
    });
  }
  return points;
}

function expectCoverageMatches(
  capsules: readonly Capsule[],
  queries: readonly Point[],
  label: string,
): number {
  const polygons = pathPolygons(capsules);
  let decided = 0;
  for (const query of queries) {
    const margin = inkMargin(query, capsules);
    if (Math.abs(margin) < BOUNDARY_TOLERANCE) {
      continue;
    }
    decided += 1;
    expect(
      isPointInFilledPath(query, polygons),
      `${label}: point (${query.x}, ${query.y}) with margin ${margin}`,
    ).toBe(margin > 0);
  }
  return decided;
}

function capsule(overrides: Partial<Capsule>): Capsule {
  return {
    startX: 0,
    startY: 0,
    startRadius: 5,
    endX: 20,
    endY: 0,
    endRadius: 5,
    isStartFlat: false,
    isEndFlat: false,
    ...overrides,
  };
}

function straightStroke(): { samples: StrokeSamples; halfWidths: Float32Array } {
  const samples = strokeSamplesFromPoints(
    Array.from({ length: 11 }, (_, index) => ({ x: index * 10, y: 0 })),
  );
  return { samples, halfWidths: new Float32Array(11).fill(5) };
}

describe('addCapsuleToPath', () => {
  it('draws the hull of two equal discs: area π·r² + 2·r·d, wound clockwise on screen', () => {
    const [polygon] = pathPolygons([capsule({})]);
    expect(signedPolygonArea(polygon ?? [])).toBeCloseTo(Math.PI * 25 + 200, 0);
  });

  it('draws a single disc for a capsule of no length', () => {
    const sink = new RecordingPathSink();
    addCapsuleToPath(sink, capsule({ endX: 0, startRadius: 2, endRadius: 7, isStartFlat: true }));
    expect(sink.commands).toEqual([
      { type: 'moveTo', x: 7, y: 0 },
      { type: 'arc', centerX: 0, centerY: 0, radius: 7, startAngle: 0, endAngle: 2 * Math.PI },
      { type: 'closePath' },
    ]);
  });

  it('draws only the larger disc when it contains the smaller', () => {
    const polygons = pathPolygons([capsule({ startRadius: 12, endX: 3, endRadius: 2 })]);
    expect(polygons).toHaveLength(1);
    expect(signedPolygonArea(polygons[0] ?? [])).toBeCloseTo(Math.PI * 144, 0);
  });

  it('adds nothing for a capsule with no area', () => {
    const sink = new RecordingPathSink();
    addCapsuleToPath(sink, capsule({ startRadius: 0, endRadius: 0 }));
    addCapsuleToPath(sink, capsule({ startRadius: -1, endRadius: 0 }));
    expect(sink.commands).toEqual([]);
  });

  it('caps a flat end with a straight edge through its centre: a rectangle when both are', () => {
    const polygons = pathPolygons([capsule({ isStartFlat: true, isEndFlat: true })]);
    expect(signedPolygonArea(polygons[0] ?? [])).toBeCloseTo(200, 6);
    expect(isPointInFilledPath({ x: -0.01, y: 0 }, polygons)).toBe(false);
    expect(isPointInFilledPath({ x: 20.01, y: 0 }, polygons)).toBe(false);
    expect(isPointInFilledPath({ x: 0.01, y: 4.9 }, polygons)).toBe(true);
  });

  it('matches the swept disc for every combination of radii and caps', () => {
    const random = createSeededRandom(31);
    const radii = [0, 1.5, 6];
    for (const startRadius of radii) {
      for (const endRadius of radii) {
        for (const length of [1, 4, 25]) {
          for (const [isStartFlat, isEndFlat] of [
            [false, false],
            [true, false],
            [false, true],
            [true, true],
          ] as const) {
            if (startRadius === 0 && endRadius === 0) {
              continue;
            }
            const angle = random.between(0, 2 * Math.PI);
            const shape = capsule({
              startX: 3,
              startY: -2,
              startRadius,
              endX: 3 + length * Math.cos(angle),
              endY: -2 + length * Math.sin(angle),
              endRadius,
              isStartFlat,
              isEndFlat,
            });
            const queries = Array.from({ length: 150 }, () => ({
              x: random.between(-12, 32),
              y: random.between(-30, 30),
            }));
            expectCoverageMatches(
              [shape],
              queries,
              `radii ${startRadius}→${endRadius}, length ${length}, ` +
                `flat ${isStartFlat}/${isEndFlat}`,
            );
          }
        }
      }
    }
  });
});

describe('strokeCapsules', () => {
  it('yields one round capsule per segment of an uncut stroke', () => {
    const { samples, halfWidths } = straightStroke();
    const capsules = [...strokeCapsules(samples, halfWidths, visibleIntervals(11, []))];
    expect(capsules).toHaveLength(10);
    expect(capsules[3]).toEqual(capsule({ startX: 30, endX: 40 }));
  });

  it('yields exactly the capsules the wet layer painted segment by segment', () => {
    const samples = randomTrace(createSeededRandom(32), 30);
    const halfWidths = brushHalfWidths(PEN_BRUSH, samples, 6, 'pen');
    const committed = [...strokeCapsules(samples, halfWidths, visibleIntervals(30, []))];
    const wet = Array.from({ length: 29 }, (_, index) =>
      segmentCapsule(samples, halfWidths, index),
    );
    expect(committed).toEqual(wet);
  });

  it('yields a disc for a stroke of one sample, and nothing once it is erased', () => {
    const samples = strokeSamplesFromPoints([{ x: 4, y: 5 }]);
    const halfWidths = new Float32Array([3]);
    expect([...strokeCapsules(samples, halfWidths, visibleIntervals(1, []))]).toEqual([
      capsule({ startX: 4, startY: 5, startRadius: 3, endX: 4, endY: 5, endRadius: 3 }),
    ]);
    const erased = visibleIntervals(1, normalizeCuts([{ from: 0, to: 0 }], 1));
    expect([...strokeCapsules(samples, halfWidths, erased)]).toEqual([]);
  });

  it('interpolates position and half-width at fractional ends and caps cut ends flat', () => {
    const samples = strokeSamplesFromPoints([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 20, y: 0 },
    ]);
    const halfWidths = new Float32Array([2, 4, 8]);
    const cuts = normalizeCuts([{ from: 0.5, to: 1.25 }], 3);
    expect([...strokeCapsules(samples, halfWidths, visibleIntervals(3, cuts))]).toEqual([
      capsule({ startRadius: 2, endX: 5, endRadius: 3, isEndFlat: true }),
      capsule({ startX: 12.5, startRadius: 5, endX: 20, endRadius: 8, isStartFlat: true }),
    ]);
  });

  it('caps a whole capsule when the cut starts exactly on a sample', () => {
    const { samples, halfWidths } = straightStroke();
    const cuts = normalizeCuts([{ from: 3, to: 5 }], 11);
    const capsules = [...strokeCapsules(samples, halfWidths, visibleIntervals(11, cuts))];
    expect(capsules).toHaveLength(8);
    expect(capsules[2]).toEqual(capsule({ startX: 20, endX: 30, isEndFlat: true }));
    expect(capsules[3]).toEqual(capsule({ startX: 50, endX: 60, isStartFlat: true }));
  });

  it('tolerates intervals that are out of range, empty or not finite', () => {
    const { samples, halfWidths } = straightStroke();
    const capsules = [
      ...strokeCapsules(samples, halfWidths, [
        { from: -5, to: 0.5 },
        { from: 4, to: 4 },
        { from: Number.NaN, to: 6 },
        { from: 9.5, to: 99 },
      ]),
    ];
    expect(capsules).toEqual([
      capsule({ endX: 5, isEndFlat: true }),
      capsule({ startX: 95, endX: 100, isStartFlat: true }),
    ]);
  });
});

describe('the shape of a stroke', () => {
  it('leaves no ink past a cut and adds no cap to it; the stroke’s own ends stay round', () => {
    const { samples, halfWidths } = straightStroke();
    const cuts = normalizeCuts([{ from: 2.5, to: 3.5 }], 11);
    const polygons = pathPolygons(strokeCapsules(samples, halfWidths, visibleIntervals(11, cuts)));
    const isInk = (x: number, y: number): boolean => isPointInFilledPath({ x, y }, polygons);

    expect(isInk(24.9, 0)).toBe(true);
    expect(isInk(24.9, 4.9)).toBe(true);
    expect(isInk(25.1, 0)).toBe(false);
    expect(isInk(30, 0)).toBe(false);
    expect(isInk(34.9, 4)).toBe(false);
    expect(isInk(35.1, -4.9)).toBe(true);
    // Round caps at the stroke's natural ends.
    expect(isInk(-4.9, 0)).toBe(true);
    expect(isInk(104.9, 0)).toBe(true);
    expect(isInk(-4, 4)).toBe(false);
  });

  it('covers exactly the swept discs on random traces with noisy pressure', () => {
    const random = createSeededRandom(33);
    let decided = 0;
    for (let round = 0; round < 40; round += 1) {
      const samples = randomTrace(random, 12);
      const halfWidths = brushHalfWidths(PEN_BRUSH, samples, random.between(3, 14), 'pen');
      const capsules = [...strokeCapsules(samples, halfWidths, visibleIntervals(12, []))];
      decided += expectCoverageMatches(
        capsules,
        queryPoints(random, samples, 250),
        `trace ${round}`,
      );
    }
    expect(decided).toBeGreaterThan(8000);
  });

  it('covers exactly the swept discs, capped flat at cuts, on random cut traces', () => {
    const random = createSeededRandom(34);
    let decided = 0;
    for (let round = 0; round < 40; round += 1) {
      const samples = randomTrace(random, 12);
      const halfWidths = brushHalfWidths(PEN_BRUSH, samples, random.between(3, 14), 'pen');
      const visible = visibleIntervals(12, randomCuts(random, 12));
      const capsules = [...strokeCapsules(samples, halfWidths, visible)];
      decided += expectCoverageMatches(
        capsules,
        queryPoints(random, samples, 250),
        `cut trace ${round}`,
      );
    }
    expect(decided).toBeGreaterThan(8000);
  });

  it('winds every sub-path the same way, so a single non-zero fill is their union', () => {
    const random = createSeededRandom(35);
    for (let round = 0; round < 20; round += 1) {
      const samples = randomTrace(random, 15);
      const halfWidths = brushHalfWidths(PEN_BRUSH, samples, 8, 'pen');
      const visible = visibleIntervals(15, randomCuts(random, 15));
      for (const polygon of pathPolygons(strokeCapsules(samples, halfWidths, visible))) {
        expect(signedPolygonArea(polygon)).toBeGreaterThan(0);
      }
    }
  });
});

describe('strokeGeometry and buildStrokePath', () => {
  const samples = strokeSamplesFromPoints([
    { x: 0, y: 0, pressure: 0.5 },
    { x: 10, y: 0, pressure: 0.5 },
    { x: 20, y: 0, pressure: 0.5 },
  ]);
  const stroke: Stroke = {
    style: { layer: 'over-text', brush: PEN_BRUSH, color: '#000000ff', width: 4 },
    samples,
    input: 'pen',
    transform: null,
    cuts: [],
  };

  it('returns the stroke as it is when there is no transform', () => {
    const geometry = strokeGeometry(stroke);
    expect(geometry.samples).toBe(samples);
    expect(geometry.halfWidths).toEqual(brushHalfWidths(PEN_BRUSH, samples, 4, 'pen'));
    expect(geometry.visibleIntervals).toEqual([{ from: 0, to: 2 }]);
  });

  it('transforms the centreline and scales half-widths by √|det|', () => {
    const transform = [0, 3, -3, 0, 100, 50] as const;
    const geometry = strokeGeometry({ ...stroke, transform });
    expect([...geometry.samples.positions]).toEqual([100, 50, 100, 80, 100, 110]);
    const brushWidths = brushHalfWidths(PEN_BRUSH, samples, 4, 'pen');
    expect(geometry.halfWidths[1]).toBeCloseTo((brushWidths[1] ?? 0) * 3, 5);
    expect([...samples.positions]).toEqual([0, 0, 10, 0, 20, 0]);
  });

  it('uses cached half-widths when given and honours cuts', () => {
    const cached = new Float32Array([1, 1, 1]);
    const geometry = strokeGeometry({ ...stroke, cuts: [{ from: 0.5, to: 1 }] }, cached);
    expect(geometry.halfWidths).toBe(cached);
    expect(geometry.visibleIntervals).toEqual([
      { from: 0, to: 0.5 },
      { from: 1, to: 2 },
    ]);
  });

  it('builds the same shape, moved, for a translated stroke', () => {
    const plain = new RecordingPathSink();
    const moved = new RecordingPathSink();
    buildStrokePath(plain, stroke);
    buildStrokePath(moved, { ...stroke, transform: translationAffine(40, -7) });
    const plainPolygons = flattenPathCommands(plain.commands);
    const movedPolygons = flattenPathCommands(moved.commands);
    expect(plainPolygons).toHaveLength(2);
    expect(movedPolygons.map((polygon) => signedPolygonArea(polygon))).toEqual(
      plainPolygons.map((polygon) => expect.closeTo(signedPolygonArea(polygon), 6)),
    );
    expect(isPointInFilledPath({ x: 10, y: 0 }, plainPolygons)).toBe(true);
    expect(isPointInFilledPath({ x: 50, y: -7 }, movedPolygons)).toBe(true);
    expect(isPointInFilledPath({ x: 10, y: 0 }, movedPolygons)).toBe(false);
  });

  it('paints a rotated, scaled, cut stroke where the transformed swept discs are', () => {
    const random = createSeededRandom(36);
    const trace = randomTrace(random, 10);
    const rotated: Stroke = {
      ...stroke,
      samples: trace,
      transform: composeAffine(
        translationAffine(30, -20),
        composeAffine(rotationAffine(0.7), scalingAffine(1.7, 1.7, { x: 5, y: 5 })),
      ),
      cuts: normalizeCuts([{ from: 2.2, to: 3.1 }], 10),
    };
    const geometry = strokeGeometry(rotated);
    const capsules = [
      ...strokeCapsules(geometry.samples, geometry.halfWidths, geometry.visibleIntervals),
    ];
    const sink = new RecordingPathSink();
    buildStrokePath(sink, rotated);
    const polygons = flattenPathCommands(sink.commands, Math.PI / 96);
    for (const query of queryPoints(random, geometry.samples, 300)) {
      const margin = inkMargin(query, capsules);
      if (Math.abs(margin) >= BOUNDARY_TOLERANCE) {
        expect(isPointInFilledPath(query, polygons)).toBe(margin > 0);
      }
    }
  });
});
