import type { BrushId, StrokeInput, StrokeSamples } from '@inkleaf/core';
import { DEFAULT_BRUSH, HIGHLIGHTER_BRUSH, PEN_BRUSH } from '@inkleaf/core';

/**
 * A brush: the rule that turns a stroke's samples into a shape (format specification §4.4).
 * The shape is always the union of capsules along the centreline; what a brush decides is the
 * half-width at each sample.
 *
 * Changing what a registered brush computes changes how stored strokes look. A different look
 * is a new brush version, never an edit to an existing one.
 */
export interface Brush {
  readonly id: BrushId;

  /**
   * The half-width of the shape at each sample, in the samples' own units, before any stroke
   * transform. A pure function of its arguments.
   *
   * @param width - the stroke's nominal width in page units.
   * @param input - the kind of device that drew the stroke.
   */
  halfWidths(samples: StrokeSamples, width: number, input: StrokeInput): Float32Array;

  /**
   * How many leading samples have a half-width that appending further samples can no longer
   * change. The wet layer may paint those for good; the rest belong to the provisional tail.
   */
  settledCount(samples: StrokeSamples): number;
}

/** `pen/1`: exponent applied to measured pressure. */
const PEN_PRESSURE_EXPONENT = 0.7;
/** `pen/1`: half-width is `width / 2 × (PEN_BASE + PEN_GAIN × p′)`. */
const PEN_BASE = 0.35;
const PEN_GAIN = 1.3;

/**
 * The measured pressure at which `pen/1` draws a line exactly `width` wide (`p′ = 0.5`). Use it
 * for ink that should have the nominal width, such as recognised shapes.
 */
export const PEN_NOMINAL_PRESSURE = 0.5 ** (1 / PEN_PRESSURE_EXPONENT);

/** `pen/1` simulated pressure: `p′` of a pen at rest, and the value fast movement tends to. */
const SIMULATED_SLOW = 0.7;
const SIMULATED_FAST = 0.2;
/** Speed, in page units per millisecond, at which `p′` is halfway between the two. */
const SIMULATED_HALF_SPEED = 0.6;
/** `p′` before any speed is known, and throughout a stroke that recorded no times. */
const SIMULATED_NEUTRAL = 0.5;
/** Time constant of the low-pass filter on simulated pressure. */
const SIMULATED_TIME_CONSTANT_MS = 60;
/** The ends of a simulated stroke taper over this many samples… */
const RAMP_SAMPLE_COUNT = 4;
/** …from this fraction of `p′` at the very end. */
const RAMP_FLOOR = 0.5;

function sanitizeWidth(width: number): number {
  return Number.isFinite(width) && width > 0 ? width : 0;
}

function rampFactor(samplesFromEnd: number): number {
  return RAMP_FLOOR + (1 - RAMP_FLOOR) * Math.min(1, samplesFromEnd / RAMP_SAMPLE_COUNT);
}

/**
 * Simulated `p′` for a stroke without a pressure channel, before the tapers: slower is heavier,
 * low-pass filtered. The value at a sample depends only on that sample and those before it.
 */
function simulatedPressures(samples: StrokeSamples): Float32Array {
  const pressures = new Float32Array(samples.count);
  const timesMs = samples.timesMs;
  let pressure = SIMULATED_NEUTRAL;
  // Samples that share a timestamp still cover ground; it is credited to the next interval.
  let pendingDistance = 0;
  for (let index = 0; index < samples.count; index += 1) {
    if (index > 0 && timesMs !== null) {
      pendingDistance += Math.hypot(
        (samples.positions[index * 2] ?? 0) - (samples.positions[index * 2 - 2] ?? 0),
        (samples.positions[index * 2 + 1] ?? 0) - (samples.positions[index * 2 - 1] ?? 0),
      );
      const elapsedMs = (timesMs[index] ?? 0) - (timesMs[index - 1] ?? 0);
      if (elapsedMs > 0) {
        const speed = pendingDistance / elapsedMs;
        const target =
          SIMULATED_FAST + (SIMULATED_SLOW - SIMULATED_FAST) / (1 + speed / SIMULATED_HALF_SPEED);
        pressure += (1 - Math.exp(-elapsedMs / SIMULATED_TIME_CONSTANT_MS)) * (target - pressure);
        pendingDistance = 0;
      }
    }
    pressures[index] = pressure;
  }
  return pressures;
}

const penBrush: Brush = {
  id: PEN_BRUSH,
  halfWidths(samples, width) {
    const halfWidth = sanitizeWidth(width) / 2;
    const halfWidths = new Float32Array(samples.count);
    const measured = samples.pressures;
    if (measured !== null) {
      for (let index = 0; index < samples.count; index += 1) {
        const pressure = Math.min(1, Math.max(0, measured[index] ?? 0));
        halfWidths[index] = halfWidth * (PEN_BASE + PEN_GAIN * pressure ** PEN_PRESSURE_EXPONENT);
      }
      return halfWidths;
    }
    const simulated = simulatedPressures(samples);
    const lastIndex = samples.count - 1;
    for (let index = 0; index <= lastIndex; index += 1) {
      const taper = Math.min(rampFactor(index), rampFactor(lastIndex - index));
      halfWidths[index] = halfWidth * (PEN_BASE + PEN_GAIN * (simulated[index] ?? 0) * taper);
    }
    return halfWidths;
  },
  settledCount(samples) {
    // Only the taper at the end of a simulated stroke looks ahead.
    return samples.pressures !== null
      ? samples.count
      : Math.max(0, samples.count - RAMP_SAMPLE_COUNT);
  },
};

const highlighterBrush: Brush = {
  id: HIGHLIGHTER_BRUSH,
  halfWidths(samples, width) {
    return new Float32Array(samples.count).fill(sanitizeWidth(width) / 2);
  },
  settledCount(samples) {
    return samples.count;
  },
};

const BRUSHES: ReadonlyMap<BrushId, Brush> = new Map([
  [penBrush.id, penBrush],
  [highlighterBrush.id, highlighterBrush],
]);

/** True when this build knows the brush; an unknown brush is rendered as the default one. */
export function isKnownBrush(brushId: BrushId): boolean {
  return BRUSHES.has(brushId);
}

/**
 * The brush with the given id. A stroke may name a brush from a newer version of the app; it
 * is then drawn with the default brush rather than not at all.
 */
export function getBrush(brushId: BrushId): Brush {
  const brush = BRUSHES.get(brushId) ?? BRUSHES.get(DEFAULT_BRUSH);
  if (brush === undefined) {
    throw new TypeError('The default brush is not registered');
  }
  return brush;
}

/**
 * The half-width of a stroke's shape at each of its samples, in the samples' own units (a
 * stroke's transform scales them afterwards).
 *
 * With a pressure channel the width follows the measured pressure. Without one, `pen/1`
 * simulates pressure from speed; that simulation is causal except for the taper over the last
 * few samples — see {@link settledHalfWidthCount}.
 */
export function brushHalfWidths(
  brushId: BrushId,
  samples: StrokeSamples,
  width: number,
  input: StrokeInput,
): Float32Array {
  return getBrush(brushId).halfWidths(samples, width, input);
}

/**
 * How many leading half-widths of a stroke in progress are final: appending samples will not
 * change them, so the wet layer may paint them on its accumulate-only canvas. The remaining
 * samples must stay in the provisional tail until more samples arrive or the stroke ends.
 */
export function settledHalfWidthCount(brushId: BrushId, samples: StrokeSamples): number {
  return getBrush(brushId).settledCount(samples);
}
