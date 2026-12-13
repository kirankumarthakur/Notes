import type { StrokeSamplePoint, StrokeSamples } from '@inkleaf/core';
import { HIGHLIGHTER_BRUSH, PEN_BRUSH, strokeSamplesFromPoints } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import { createSeededRandom } from '../testing/seeded-random';
import {
  brushHalfWidths,
  getBrush,
  isKnownBrush,
  PEN_NOMINAL_PRESSURE,
  settledHalfWidthCount,
} from './brush';

function measuredStroke(pressures: readonly number[]): StrokeSamples {
  return strokeSamplesFromPoints(
    pressures.map((pressure, index) => ({ x: index * 3, y: 0, pressure, timeMs: index * 8 })),
  );
}

/** A stroke without a pressure channel drawn at constant `speed` (page units per millisecond). */
function timedStroke(speed: number, count: number, stepMs = 8): StrokeSamples {
  const points: StrokeSamplePoint[] = [];
  for (let index = 0; index < count; index += 1) {
    points.push({ x: index * stepMs * speed, y: 0, timeMs: index * stepMs });
  }
  return strokeSamplesFromPoints(points);
}

function at(values: Float32Array, index: number): number {
  const value = values[index];
  if (value === undefined) {
    throw new RangeError(`No half-width at index ${index}`);
  }
  return value;
}

describe('brush registry', () => {
  it('knows the brushes of the format', () => {
    expect(isKnownBrush(PEN_BRUSH)).toBe(true);
    expect(isKnownBrush(HIGHLIGHTER_BRUSH)).toBe(true);
    expect(getBrush(HIGHLIGHTER_BRUSH).id).toBe('highlighter/1');
  });

  it('falls back to pen/1 for a brush it does not know', () => {
    expect(isKnownBrush('airbrush/7')).toBe(false);
    expect(getBrush('airbrush/7').id).toBe('pen/1');
    const samples = measuredStroke([0.1, 0.5, 0.9]);
    expect(brushHalfWidths('airbrush/7', samples, 4, 'pen')).toEqual(
      brushHalfWidths(PEN_BRUSH, samples, 4, 'pen'),
    );
    expect(brushHalfWidths('', samples, 4, 'pen')).toEqual(
      brushHalfWidths(PEN_BRUSH, samples, 4, 'pen'),
    );
  });
});

describe('highlighter/1', () => {
  it('is half the width everywhere, whatever the pressure', () => {
    const samples = measuredStroke([0, 0.3, 1, 0.6]);
    expect([...brushHalfWidths(HIGHLIGHTER_BRUSH, samples, 18, 'pen')]).toEqual([9, 9, 9, 9]);
    expect(settledHalfWidthCount(HIGHLIGHTER_BRUSH, samples)).toBe(4);
  });
});

describe('pen/1 with measured pressure', () => {
  it('follows width/2 × (0.35 + 1.3 · p^0.7)', () => {
    const pressures = [0, 0.25, 0.5, 0.75, 1];
    const halfWidths = brushHalfWidths(PEN_BRUSH, measuredStroke(pressures), 4, 'pen');
    pressures.forEach((pressure, index) => {
      expect(at(halfWidths, index)).toBeCloseTo(2 * (0.35 + 1.3 * pressure ** 0.7), 5);
    });
    expect(at(halfWidths, 0)).toBeCloseTo(0.7, 6);
    expect(at(halfWidths, 4)).toBeCloseTo(3.3, 6);
  });

  it('draws exactly the nominal width at the nominal pressure', () => {
    const samples = measuredStroke([PEN_NOMINAL_PRESSURE, PEN_NOMINAL_PRESSURE]);
    expect(at(brushHalfWidths(PEN_BRUSH, samples, 6, 'pen'), 0)).toBeCloseTo(3, 5);
  });

  it('is settled at every sample: measured pressure never looks ahead', () => {
    const pressures = [0.2, 0.4, 0.6, 0.8, 0.6, 0.4];
    const whole = brushHalfWidths(PEN_BRUSH, measuredStroke(pressures), 3, 'pen');
    for (let count = 1; count <= pressures.length; count += 1) {
      const prefix = measuredStroke(pressures.slice(0, count));
      expect(settledHalfWidthCount(PEN_BRUSH, prefix)).toBe(count);
      expect([...brushHalfWidths(PEN_BRUSH, prefix, 3, 'pen')]).toEqual([...whole.slice(0, count)]);
    }
  });

  it('does not depend on speed or on the kind of device', () => {
    const slow = strokeSamplesFromPoints([
      { x: 0, y: 0, pressure: 0.4, timeMs: 0 },
      { x: 1, y: 0, pressure: 0.4, timeMs: 500 },
    ]);
    const fast = strokeSamplesFromPoints([
      { x: 0, y: 0, pressure: 0.4, timeMs: 0 },
      { x: 300, y: 0, pressure: 0.4, timeMs: 5 },
    ]);
    expect(brushHalfWidths(PEN_BRUSH, slow, 4, 'pen')).toEqual(
      brushHalfWidths(PEN_BRUSH, fast, 4, 'touch'),
    );
  });
});

describe('pen/1 without a pressure channel', () => {
  it('is heavier when drawn slowly', () => {
    const slow = brushHalfWidths(PEN_BRUSH, timedStroke(0.05, 60), 4, 'mouse');
    const fast = brushHalfWidths(PEN_BRUSH, timedStroke(3, 60), 4, 'mouse');
    expect(at(slow, 30)).toBeGreaterThan(at(fast, 30) * 1.3);
  });

  it('stays within the range the pen formula allows', () => {
    const random = createSeededRandom(21);
    for (let round = 0; round < 50; round += 1) {
      const points: StrokeSamplePoint[] = [];
      let timeMs = 0;
      for (let index = 0; index < 40; index += 1) {
        timeMs += random.integer(30);
        points.push({ x: random.between(-500, 500), y: random.between(-500, 500), timeMs });
      }
      for (const halfWidth of brushHalfWidths(
        PEN_BRUSH,
        strokeSamplesFromPoints(points),
        4,
        'mouse',
      )) {
        expect(halfWidth).toBeGreaterThanOrEqual(2 * 0.35);
        expect(halfWidth).toBeLessThanOrEqual(2 * 1.65);
      }
    }
  });

  it('changes smoothly when the speed jumps: pressure is low-pass filtered', () => {
    const points: StrokeSamplePoint[] = [];
    let x = 0;
    for (let index = 0; index < 60; index += 1) {
      x += index < 30 ? 0.4 : 24;
      points.push({ x, y: 0, timeMs: index * 8 });
    }
    const halfWidths = brushHalfWidths(PEN_BRUSH, strokeSamplesFromPoints(points), 4, 'mouse');
    const beforeJump = at(halfWidths, 29);
    const settled = at(halfWidths, 54);
    expect(settled).toBeLessThan(beforeJump);
    // One sample after the jump the width has covered only a fraction of the way.
    expect(beforeJump - at(halfWidths, 30)).toBeLessThan(0.25 * (beforeJump - settled));
    for (let index = 30; index < 54; index += 1) {
      expect(at(halfWidths, index + 1)).toBeLessThanOrEqual(at(halfWidths, index));
    }
  });

  it('tapers in over the first samples and out over the last', () => {
    const halfWidths = brushHalfWidths(PEN_BRUSH, timedStroke(0.3, 40), 4, 'mouse');
    for (let index = 0; index < 4; index += 1) {
      expect(at(halfWidths, index)).toBeLessThan(at(halfWidths, index + 1));
      expect(at(halfWidths, 39 - index)).toBeLessThan(at(halfWidths, 38 - index));
    }
    expect(at(halfWidths, 0)).toBeLessThan(0.8 * at(halfWidths, 20));
    expect(at(halfWidths, 39)).toBeLessThan(0.8 * at(halfWidths, 20));
  });

  it('is causal up to the settled count: only the last few samples change as ink is added', () => {
    const random = createSeededRandom(22);
    const points: StrokeSamplePoint[] = [];
    let timeMs = 0;
    let x = 0;
    for (let index = 0; index < 50; index += 1) {
      timeMs += 4 + random.integer(10);
      x += random.between(0.2, 12);
      points.push({ x, y: random.between(-3, 3), timeMs });
    }
    const whole = brushHalfWidths(PEN_BRUSH, strokeSamplesFromPoints(points), 4, 'touch');
    for (let count = 1; count <= points.length; count += 1) {
      const prefix = strokeSamplesFromPoints(points.slice(0, count));
      const settledCount = settledHalfWidthCount(PEN_BRUSH, prefix);
      expect(settledCount).toBe(Math.max(0, count - 4));
      const prefixHalfWidths = brushHalfWidths(PEN_BRUSH, prefix, 4, 'touch');
      expect([...prefixHalfWidths.slice(0, settledCount)]).toEqual([
        ...whole.slice(0, settledCount),
      ]);
    }
  });

  it('credits ground covered by samples that share a timestamp', () => {
    const shared = strokeSamplesFromPoints(
      Array.from({ length: 40 }, (_, index) => ({
        x: index * 10,
        y: 0,
        timeMs: Math.floor(index / 2) * 16,
      })),
    );
    const even = strokeSamplesFromPoints(
      Array.from({ length: 40 }, (_, index) => ({ x: index * 10, y: 0, timeMs: index * 8 })),
    );
    const sharedHalfWidths = brushHalfWidths(PEN_BRUSH, shared, 4, 'mouse');
    const evenHalfWidths = brushHalfWidths(PEN_BRUSH, even, 4, 'mouse');
    expect(at(sharedHalfWidths, 25)).toBeCloseTo(at(evenHalfWidths, 25), 1);
  });

  it('uses a neutral pressure when the stroke recorded no times', () => {
    const samples = strokeSamplesFromPoints(
      Array.from({ length: 20 }, (_, index) => ({ x: index * 5, y: 0 })),
    );
    const halfWidths = brushHalfWidths(PEN_BRUSH, samples, 4, 'mouse');
    expect(at(halfWidths, 10)).toBeCloseTo(2, 6);
  });

  it('gives a dot a visible size', () => {
    const dot = strokeSamplesFromPoints([{ x: 5, y: 5, timeMs: 0 }]);
    const halfWidths = brushHalfWidths(PEN_BRUSH, dot, 4, 'mouse');
    expect(halfWidths).toHaveLength(1);
    expect(at(halfWidths, 0)).toBeGreaterThan(1);
    expect(settledHalfWidthCount(PEN_BRUSH, dot)).toBe(0);
  });
});

describe('untrusted widths', () => {
  it('draws nothing for a width that is not a positive number', () => {
    const samples = measuredStroke([0.5, 0.5]);
    for (const width of [0, -3, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect([...brushHalfWidths(PEN_BRUSH, samples, width, 'pen')]).toEqual([0, 0]);
      expect([...brushHalfWidths(HIGHLIGHTER_BRUSH, samples, width, 'pen')]).toEqual([0, 0]);
    }
  });
});
