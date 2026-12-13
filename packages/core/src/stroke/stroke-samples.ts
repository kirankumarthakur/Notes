import type { Point, Rect } from '../geometry';
import { EMPTY_RECT } from '../geometry';
import type { StrokeSamples } from './stroke';

/** One point of a trace as an input pipeline produces it. Optional channels are all-or-nothing. */
export interface StrokeSamplePoint {
  /** Page units. */
  readonly x: number;
  readonly y: number;
  /** Measured pressure `0…1`; omit when the device has no pressure sensor. */
  readonly pressure?: number;
  /** Milliseconds since the stroke began. */
  readonly timeMs?: number;
  /** Degrees `-90…90`. */
  readonly tiltXDegrees?: number;
  readonly tiltYDegrees?: number;
}

/** A position along a trace with its interpolated pressure. */
export interface InterpolatedSample extends Point {
  /** Interpolated measured pressure, or `null` when the stroke has no pressure channel. */
  readonly pressure: number | null;
}

const INITIAL_CAPACITY = 64;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Accumulates the samples of a stroke in progress in growable typed arrays.
 *
 * Which optional channels a stroke has is decided by its first sample: a stroke either has
 * pressure for every sample or for none, and likewise time and tilt. Later samples that lack a
 * channel the stroke has repeat the previous value.
 */
export class StrokeSamplesBuilder {
  private sampleCount = 0;
  private positions = new Float32Array(INITIAL_CAPACITY * 2);
  private pressures: Float32Array | null = null;
  private timesMs: Uint32Array | null = null;
  private tiltsDegrees: Int8Array | null = null;

  get count(): number {
    return this.sampleCount;
  }

  /** @throws RangeError if a coordinate is not finite. */
  append(sample: StrokeSamplePoint): void {
    if (!Number.isFinite(sample.x) || !Number.isFinite(sample.y)) {
      throw new RangeError('Sample coordinates must be finite');
    }
    const index = this.sampleCount;
    if (index === 0) {
      this.pressures = sample.pressure === undefined ? null : new Float32Array(INITIAL_CAPACITY);
      this.timesMs = sample.timeMs === undefined ? null : new Uint32Array(INITIAL_CAPACITY);
      this.tiltsDegrees =
        sample.tiltXDegrees === undefined || sample.tiltYDegrees === undefined
          ? null
          : new Int8Array(INITIAL_CAPACITY * 2);
    }
    this.ensureCapacity(index + 1);

    this.positions[index * 2] = sample.x;
    this.positions[index * 2 + 1] = sample.y;
    if (this.pressures !== null) {
      const previous = index > 0 ? (this.pressures[index - 1] ?? 0) : 0;
      const pressure = sample.pressure;
      this.pressures[index] =
        pressure === undefined || !Number.isFinite(pressure) ? previous : clamp(pressure, 0, 1);
    }
    if (this.timesMs !== null) {
      // Time never runs backwards within a stroke, whatever the event timestamps claim.
      const previous = index > 0 ? (this.timesMs[index - 1] ?? 0) : 0;
      const timeMs = sample.timeMs;
      this.timesMs[index] =
        timeMs === undefined || !Number.isFinite(timeMs)
          ? previous
          : Math.max(previous, Math.round(timeMs));
    }
    if (this.tiltsDegrees !== null) {
      const previousX = index > 0 ? (this.tiltsDegrees[index * 2 - 2] ?? 0) : 0;
      const previousY = index > 0 ? (this.tiltsDegrees[index * 2 - 1] ?? 0) : 0;
      const tiltX = sample.tiltXDegrees;
      const tiltY = sample.tiltYDegrees;
      this.tiltsDegrees[index * 2] =
        tiltX === undefined || !Number.isFinite(tiltX) ? previousX : clamp(tiltX, -90, 90);
      this.tiltsDegrees[index * 2 + 1] =
        tiltY === undefined || !Number.isFinite(tiltY) ? previousY : clamp(tiltY, -90, 90);
    }
    this.sampleCount = index + 1;
  }

  /** Forgets every sample after the first `count`, e.g. to drop a provisional tail. */
  truncate(count: number): void {
    if (!Number.isInteger(count) || count < 0 || count > this.sampleCount) {
      throw new RangeError(`Cannot truncate ${this.sampleCount} samples to ${count}`);
    }
    this.sampleCount = count;
  }

  /**
   * A zero-copy view of the samples so far. Valid only until the next `append` or `truncate`;
   * use {@link build} for anything that outlives the stroke in progress.
   */
  view(): StrokeSamples {
    const count = this.sampleCount;
    return {
      count,
      positions: this.positions.subarray(0, count * 2),
      pressures: this.pressures === null ? null : this.pressures.subarray(0, count),
      timesMs: this.timesMs === null ? null : this.timesMs.subarray(0, count),
      tiltsDegrees: this.tiltsDegrees === null ? null : this.tiltsDegrees.subarray(0, count * 2),
    };
  }

  /**
   * An independent copy of the samples so far.
   * @throws RangeError if no sample has been appended: a stroke has at least one.
   */
  build(): StrokeSamples {
    if (this.sampleCount === 0) {
      throw new RangeError('A stroke needs at least one sample');
    }
    const view = this.view();
    return {
      count: view.count,
      positions: view.positions.slice(),
      pressures: view.pressures === null ? null : view.pressures.slice(),
      timesMs: view.timesMs === null ? null : view.timesMs.slice(),
      tiltsDegrees: view.tiltsDegrees === null ? null : view.tiltsDegrees.slice(),
    };
  }

  private ensureCapacity(count: number): void {
    if (count * 2 <= this.positions.length) {
      return;
    }
    const capacity = Math.max(count, this.positions.length);
    const positions = new Float32Array(capacity * 4);
    positions.set(this.positions);
    this.positions = positions;
    if (this.pressures !== null) {
      const pressures = new Float32Array(capacity * 2);
      pressures.set(this.pressures);
      this.pressures = pressures;
    }
    if (this.timesMs !== null) {
      const timesMs = new Uint32Array(capacity * 2);
      timesMs.set(this.timesMs);
      this.timesMs = timesMs;
    }
    if (this.tiltsDegrees !== null) {
      const tiltsDegrees = new Int8Array(capacity * 4);
      tiltsDegrees.set(this.tiltsDegrees);
      this.tiltsDegrees = tiltsDegrees;
    }
  }
}

/** Builds samples from points in one call; convenient for shapes, imports and tests. */
export function strokeSamplesFromPoints(points: readonly StrokeSamplePoint[]): StrokeSamples {
  const builder = new StrokeSamplesBuilder();
  for (const point of points) {
    builder.append(point);
  }
  return builder.build();
}

/** The position of sample `index`, clamped to the stroke's range. */
export function samplePosition(samples: StrokeSamples, index: number): Point {
  const clamped = clamp(Math.trunc(index), 0, Math.max(0, samples.count - 1));
  return {
    x: samples.positions[clamped * 2] ?? 0,
    y: samples.positions[clamped * 2 + 1] ?? 0,
  };
}

/**
 * The point at a sample parameter: `i + f` lies a fraction `f` of the way from sample `i` to
 * sample `i + 1` (the space cut intervals are expressed in). Parameters outside the stroke are
 * clamped to its ends.
 */
export function sampleAt(samples: StrokeSamples, parameter: number): InterpolatedSample {
  const lastIndex = Math.max(0, samples.count - 1);
  const clamped = Number.isFinite(parameter) ? clamp(parameter, 0, lastIndex) : 0;
  const index = Math.min(Math.floor(clamped), Math.max(0, lastIndex - 1));
  const nextIndex = Math.min(index + 1, lastIndex);
  const fraction = clamped - index;

  const startX = samples.positions[index * 2] ?? 0;
  const startY = samples.positions[index * 2 + 1] ?? 0;
  const endX = samples.positions[nextIndex * 2] ?? startX;
  const endY = samples.positions[nextIndex * 2 + 1] ?? startY;

  let pressure: number | null = null;
  if (samples.pressures !== null) {
    const startPressure = samples.pressures[index] ?? 0;
    const endPressure = samples.pressures[nextIndex] ?? startPressure;
    pressure = startPressure + (endPressure - startPressure) * fraction;
  }
  return {
    x: startX + (endX - startX) * fraction,
    y: startY + (endY - startY) * fraction,
    pressure,
  };
}

/**
 * The bounding box of the sample positions alone — the centreline, without stroke width,
 * transform or cuts. (The ink engine derives painted bounds from this and the brush.)
 */
export function samplesBounds(samples: StrokeSamples): Rect {
  if (samples.count === 0) {
    return EMPTY_RECT;
  }
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (let index = 0; index < samples.count; index += 1) {
    const x = samples.positions[index * 2] ?? 0;
    const y = samples.positions[index * 2 + 1] ?? 0;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}
