import { describe, expect, it } from 'vitest';
import { createSeededRandom } from '../testing/seeded-random';
import type { PointerSample } from './pointer-sample';
import { StrokeStabilizer } from './stroke-stabilizer';

function sample(x: number, y: number, timeMs: number, pressure = 0.5): PointerSample {
  return { x, y, pressure, tiltX: 3, tiltY: -4, timeMs, pointerType: 'pen', buttons: 1 };
}

/** A horizontal line drawn at `speed` page units per second with Gaussian jitter. */
function noisyLine(speed: number, seed: number, count = 200, stepMs = 8): PointerSample[] {
  const random = createSeededRandom(seed);
  const samples: PointerSample[] = [];
  for (let index = 0; index < count; index += 1) {
    const timeMs = index * stepMs;
    samples.push(
      sample((speed * timeMs) / 1000 + random.gaussian(0.6), random.gaussian(0.6), timeMs),
    );
  }
  return samples;
}

function verticalRoughness(samples: readonly PointerSample[]): number {
  let total = 0;
  for (const entry of samples) {
    total += entry.y * entry.y;
  }
  return Math.sqrt(total / samples.length);
}

describe('StrokeStabilizer', () => {
  it('returns the first sample unchanged', () => {
    const stabilizer = new StrokeStabilizer({ zoom: 1 });
    expect(stabilizer.push(sample(10, 20, 0))).toEqual(sample(10, 20, 0));
  });

  it('is causal: an emitted position does not depend on what comes after it', () => {
    const trace = noisyLine(300, 1);
    const whole = new StrokeStabilizer({ zoom: 1 });
    const emittedWhole = trace.map((entry) => whole.push(entry));

    for (const prefixLength of [1, 2, 17, 120]) {
      const partial = new StrokeStabilizer({ zoom: 1 });
      const emittedPrefix = trace.slice(0, prefixLength).map((entry) => partial.push(entry));
      expect(emittedPrefix).toEqual(emittedWhole.slice(0, prefixLength));
    }
  });

  it('passes pressure, tilt, time, type and buttons through untouched', () => {
    const stabilizer = new StrokeStabilizer({ zoom: 1 });
    stabilizer.push(sample(0, 0, 0, 0.2));
    const output = stabilizer.push(sample(5, 5, 8, 0.83));
    expect(output).toMatchObject({
      pressure: 0.83,
      tiltX: 3,
      tiltY: -4,
      timeMs: 8,
      pointerType: 'pen',
      buttons: 1,
    });
  });

  it('steadies slow movement', () => {
    const trace = noisyLine(20, 2);
    const stabilizer = new StrokeStabilizer({ zoom: 1 });
    const output = trace.map((entry) => stabilizer.push(entry));
    expect(verticalRoughness(output)).toBeLessThan(0.6 * verticalRoughness(trace));
  });

  it('smooths slow movement more than fast movement', () => {
    const slowTrace = noisyLine(20, 3);
    const fastTrace = noisyLine(3000, 3);
    const slow = new StrokeStabilizer({ zoom: 1 });
    const fast = new StrokeStabilizer({ zoom: 1 });
    const slowRatio =
      verticalRoughness(slowTrace.map((entry) => slow.push(entry))) / verticalRoughness(slowTrace);
    const fastRatio =
      verticalRoughness(fastTrace.map((entry) => fast.push(entry))) / verticalRoughness(fastTrace);
    expect(slowRatio).toBeLessThan(fastRatio);
    expect(fastRatio).toBeGreaterThan(0.8);
  });

  it('follows a fast pen closely and stays between its previous output and the input', () => {
    const stabilizer = new StrokeStabilizer({ zoom: 1 });
    let previousX = 0;
    stabilizer.push(sample(0, 0, 0));
    for (let index = 1; index <= 60; index += 1) {
      // 2000 page units per second.
      const rawX = index * 16;
      const output = stabilizer.push(sample(rawX, 0, index * 8));
      expect(output.x).toBeGreaterThan(previousX);
      expect(output.x).toBeLessThanOrEqual(rawX);
      previousX = output.x;
    }
    expect(60 * 16 - previousX).toBeLessThan(4);
  });

  it('judges speed on screen: the same page trace is smoothed less when zoomed in', () => {
    const trace = noisyLine(40, 4);
    const zoomedOut = new StrokeStabilizer({ zoom: 0.25 });
    const zoomedIn = new StrokeStabilizer({ zoom: 8 });
    const roughnessOut = verticalRoughness(trace.map((entry) => zoomedOut.push(entry)));
    const roughnessIn = verticalRoughness(trace.map((entry) => zoomedIn.push(entry)));
    expect(roughnessOut).toBeLessThan(roughnessIn);
  });

  it('keeps moving through samples that share a timestamp', () => {
    const stabilizer = new StrokeStabilizer({ zoom: 1 });
    stabilizer.push(sample(0, 0, 0));
    stabilizer.push(sample(10, 0, 8));
    const first = stabilizer.push(sample(20, 0, 16));
    const second = stabilizer.push(sample(30, 0, 16));
    expect(second.x).toBeGreaterThan(first.x);
    expect(Number.isFinite(second.x)).toBe(true);
  });

  it('previews a predicted tail without advancing the filter', () => {
    const trace = noisyLine(200, 5, 20);
    const stabilizer = new StrokeStabilizer({ zoom: 1 });
    const reference = new StrokeStabilizer({ zoom: 1 });
    for (const entry of trace.slice(0, 10)) {
      stabilizer.push(entry);
      reference.push(entry);
    }
    const predicted = [sample(500, 500, 90), sample(600, 600, 98)];
    const preview = stabilizer.preview(predicted);
    expect(preview).toHaveLength(2);
    expect(preview[0]?.x).toBeGreaterThan(0);

    const next = trace[10] ?? sample(0, 0, 0);
    expect(stabilizer.push(next)).toEqual(reference.push(next));
    expect(new StrokeStabilizer({ zoom: 1 }).preview([sample(1, 2, 0)])).toEqual([sample(1, 2, 0)]);
  });

  it('starts afresh after reset', () => {
    const stabilizer = new StrokeStabilizer({ zoom: 1 });
    stabilizer.push(sample(0, 0, 0));
    stabilizer.push(sample(50, 50, 8));
    stabilizer.reset();
    expect(stabilizer.push(sample(200, 300, 1000))).toMatchObject({ x: 200, y: 300 });
  });

  it('rejects impossible options', () => {
    expect(() => new StrokeStabilizer({ zoom: 0 })).toThrow(RangeError);
    expect(() => new StrokeStabilizer({ zoom: 1, minCutoffHz: 0 })).toThrow(RangeError);
    expect(() => new StrokeStabilizer({ zoom: 1, cutoffPerSpeed: -1 })).toThrow(RangeError);
  });
});
