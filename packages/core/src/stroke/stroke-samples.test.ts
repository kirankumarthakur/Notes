import { describe, expect, it } from 'vitest';
import {
  StrokeSamplesBuilder,
  sampleAt,
  samplePosition,
  samplesBounds,
  strokeSamplesFromPoints,
} from './stroke-samples';

describe('StrokeSamplesBuilder', () => {
  it('collects positions and grows past its initial capacity', () => {
    const builder = new StrokeSamplesBuilder();
    for (let index = 0; index < 500; index += 1) {
      builder.append({ x: index, y: index * 2, pressure: 0.5, timeMs: index * 4 });
    }
    const samples = builder.build();
    expect(samples.count).toBe(500);
    expect(samples.positions.length).toBe(1000);
    expect(samplePosition(samples, 499)).toEqual({ x: 499, y: 998 });
    expect(samples.pressures?.length).toBe(500);
    expect(samples.timesMs?.[499]).toBe(1996);
    expect(samples.tiltsDegrees).toBeNull();
  });

  it('lets the first sample decide which channels a stroke has', () => {
    const withoutPressure = strokeSamplesFromPoints([
      { x: 0, y: 0 },
      { x: 1, y: 1, pressure: 0.9 },
    ]);
    expect(withoutPressure.pressures).toBeNull();

    const withPressure = strokeSamplesFromPoints([
      { x: 0, y: 0, pressure: 0.25 },
      { x: 1, y: 1 },
    ]);
    expect(Array.from(withPressure.pressures ?? [])).toEqual([0.25, 0.25]);
  });

  it('clamps pressure and tilt and keeps time monotonic', () => {
    const samples = strokeSamplesFromPoints([
      { x: 0, y: 0, pressure: 1.7, timeMs: 10, tiltXDegrees: 120, tiltYDegrees: -120 },
      { x: 1, y: 0, pressure: -1, timeMs: 4, tiltXDegrees: 10, tiltYDegrees: 20 },
    ]);
    expect(Array.from(samples.pressures ?? [])).toEqual([1, 0]);
    expect(Array.from(samples.timesMs ?? [])).toEqual([10, 10]);
    expect(Array.from(samples.tiltsDegrees ?? [])).toEqual([90, -90, 10, 20]);
  });

  it('build() is independent of later appends; view() is not', () => {
    const builder = new StrokeSamplesBuilder();
    builder.append({ x: 1, y: 1 });
    const built = builder.build();
    builder.append({ x: 2, y: 2 });
    expect(built.count).toBe(1);
    expect(builder.view().count).toBe(2);
  });

  it('truncates a provisional tail', () => {
    const builder = new StrokeSamplesBuilder();
    builder.append({ x: 0, y: 0 });
    builder.append({ x: 1, y: 0 });
    builder.append({ x: 2, y: 0 });
    builder.truncate(1);
    builder.append({ x: 5, y: 5 });
    expect(Array.from(builder.build().positions)).toEqual([0, 0, 5, 5]);
    expect(() => builder.truncate(9)).toThrow(RangeError);
  });

  it('rejects non-finite coordinates and empty strokes', () => {
    const builder = new StrokeSamplesBuilder();
    expect(() => builder.build()).toThrow(RangeError);
    expect(() => builder.append({ x: Number.NaN, y: 0 })).toThrow(RangeError);
  });
});

describe('sampleAt', () => {
  const samples = strokeSamplesFromPoints([
    { x: 0, y: 0, pressure: 0 },
    { x: 10, y: 0, pressure: 1 },
    { x: 10, y: 20, pressure: 0.5 },
  ]);

  it('interpolates position and pressure between samples', () => {
    expect(sampleAt(samples, 0.25)).toEqual({ x: 2.5, y: 0, pressure: 0.25 });
    expect(sampleAt(samples, 1.5)).toEqual({ x: 10, y: 10, pressure: 0.75 });
  });

  it('returns the samples themselves at integer parameters and clamps outside', () => {
    expect(sampleAt(samples, 2)).toEqual({ x: 10, y: 20, pressure: 0.5 });
    expect(sampleAt(samples, -3)).toEqual({ x: 0, y: 0, pressure: 0 });
    expect(sampleAt(samples, 99)).toEqual({ x: 10, y: 20, pressure: 0.5 });
  });

  it('handles a single-sample stroke and absent pressure', () => {
    const dot = strokeSamplesFromPoints([{ x: 3, y: 4 }]);
    expect(sampleAt(dot, 0)).toEqual({ x: 3, y: 4, pressure: null });
    expect(sampleAt(dot, 0.5)).toEqual({ x: 3, y: 4, pressure: null });
  });
});

describe('samplesBounds', () => {
  it('bounds the centreline', () => {
    const samples = strokeSamplesFromPoints([
      { x: 5, y: -2 },
      { x: -1, y: 7 },
      { x: 3, y: 3 },
    ]);
    expect(samplesBounds(samples)).toEqual({ x: -1, y: -2, width: 6, height: 9 });
  });
});
