import type { Affine, NewStroke, Point, StrokeSamplePoint, StrokeStyle } from '@inkleaf/core';
import {
  HIGHLIGHTER_BRUSH,
  PEN_BRUSH,
  composeAffine,
  rotationAffine,
  scalingAffine,
  strokeSamplesFromPoints,
  translationAffine,
} from '@inkleaf/core';
import type { SeededRandom } from './seeded-random';

/** Stroke builders shared by the scene and renderer tests. Test support only. */

export const PEN_STYLE: StrokeStyle = {
  layer: 'over-text',
  brush: PEN_BRUSH,
  color: '#1a1a1aff',
  width: 4,
};

export const HIGHLIGHTER_STYLE: StrokeStyle = {
  layer: 'under-text',
  brush: HIGHLIGHTER_BRUSH,
  color: '#ffe06680',
  width: 16,
};

/** A stroke through the given points. Points without pressure give a sensor-less stroke. */
export function strokeThrough(
  points: readonly StrokeSamplePoint[],
  overrides: Partial<NewStroke> = {},
): NewStroke {
  return {
    style: PEN_STYLE,
    samples: strokeSamplesFromPoints(points),
    input: 'pen',
    startedAt: 1_000,
    ...overrides,
  };
}

/** A straight pen stroke with measured pressure 0.5 from `from` to `to`, `sampleCount` samples. */
export function lineStroke(
  from: Point,
  to: Point,
  sampleCount = 11,
  overrides: Partial<NewStroke> = {},
): NewStroke {
  const points: StrokeSamplePoint[] = [];
  for (let index = 0; index < sampleCount; index += 1) {
    const fraction = sampleCount === 1 ? 0 : index / (sampleCount - 1);
    points.push({
      x: from.x + (to.x - from.x) * fraction,
      y: from.y + (to.y - from.y) * fraction,
      pressure: 0.5,
      timeMs: index * 8,
    });
  }
  return strokeThrough(points, overrides);
}

export interface RandomStrokeOptions {
  /** The strokes start within this square around the origin. */
  readonly extent: number;
  readonly maxSampleCount?: number;
}

/**
 * A wandering stroke with noisy pressure, random width, layer and — half of the time — a
 * random similarity transform. Samples sit on the format's 1/32 grid so that what is stored
 * is exactly what was built.
 */
export function randomStroke(random: SeededRandom, options: RandomStrokeOptions): NewStroke {
  const sampleCount = 1 + random.integer(options.maxSampleCount ?? 24);
  const quantize = (value: number): number => Math.round(value * 32) / 32;
  let x = random.between(-options.extent, options.extent);
  let y = random.between(-options.extent, options.extent);
  let heading = random.between(0, 2 * Math.PI);
  const hasPressure = random.chance(0.7);
  const points: StrokeSamplePoint[] = [];
  for (let index = 0; index < sampleCount; index += 1) {
    const point: StrokeSamplePoint = hasPressure
      ? {
          x: quantize(x),
          y: quantize(y),
          pressure: Math.round(random.between(0.05, 1) * 1023) / 1023,
          timeMs: index * 8,
        }
      : { x: quantize(x), y: quantize(y), timeMs: index * 8 };
    points.push(point);
    heading += random.gaussian(0.5);
    const step = random.between(2, 14);
    x += Math.cos(heading) * step;
    y += Math.sin(heading) * step;
  }
  const isHighlighter = random.chance(0.25);
  const style: StrokeStyle = isHighlighter
    ? { ...HIGHLIGHTER_STYLE, width: random.between(8, 24) }
    : { ...PEN_STYLE, width: random.between(1, 8) };
  return strokeThrough(points, {
    style,
    input: hasPressure ? 'pen' : 'mouse',
    transform: random.chance(0.5) ? randomSimilarity(random, { x, y }) : null,
  });
}

/** A translation, rotation, uniform scale and (sometimes) mirror about `pivot`, composed. */
export function randomSimilarity(random: SeededRandom, pivot: Point): Affine {
  const scale = random.chance(0.5) ? random.between(0.5, 2) : 1;
  const mirror = random.chance(0.2) ? -1 : 1;
  return composeAffine(
    translationAffine(random.between(-40, 40), random.between(-40, 40)),
    composeAffine(
      rotationAffine(random.between(0, 2 * Math.PI), pivot),
      scalingAffine(scale * mirror, scale, pivot),
    ),
  );
}
