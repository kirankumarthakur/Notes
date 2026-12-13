import type { Affine } from '../geometry';

/**
 * Which side of the text a stroke paints on. A highlighter belongs under the text so it never
 * covers it; a pen writes over it.
 */
export type StrokeLayer = 'under-text' | 'over-text';

export const STROKE_LAYERS: readonly StrokeLayer[] = ['under-text', 'over-text'];

/**
 * The rule that turns samples into a shape, as `<name>/<version>`. An open set: a reader that
 * does not know a brush renders it as {@link DEFAULT_BRUSH}. See the format specification §4.4.
 */
export type BrushId = string;

export const PEN_BRUSH: BrushId = 'pen/1';
export const HIGHLIGHTER_BRUSH: BrushId = 'highlighter/1';
export const DEFAULT_BRUSH: BrushId = PEN_BRUSH;

/** What kind of device drew a stroke. */
export type StrokeInput = 'pen' | 'touch' | 'mouse';

export const STROKE_INPUTS: readonly StrokeInput[] = ['pen', 'touch', 'mouse'];

/** How a stroke looks. Immutable; restyling a stroke replaces the properties that changed. */
export interface StrokeStyle {
  readonly layer: StrokeLayer;
  readonly brush: BrushId;
  /** `#rrggbbaa`, lowercase. */
  readonly color: string;
  /** Nominal width in page units (for `pen/1`, the width at pressure 0.5). */
  readonly width: number;
}

/**
 * The trace of one stroke: the positions the user saw while drawing (after input stabilisation)
 * with pressure exactly as the device measured it. Rendering decisions are not baked in; they
 * belong to the brush.
 *
 * Columnar typed arrays, so thousands of strokes stay cheap to hold and to scan. Treat every
 * array as read-only.
 */
export interface StrokeSamples {
  /** Number of samples; at least 1. */
  readonly count: number;
  /** Interleaved `x0, y0, x1, y1, …` in page units. Length `2 * count`. */
  readonly positions: Float32Array;
  /**
   * Measured pressure `0…1` per sample, or `null` when the device has no pressure sensor (the
   * brush then simulates pressure from speed).
   */
  readonly pressures: Float32Array | null;
  /** Milliseconds since the first sample, or `null` if timing was not recorded. */
  readonly timesMs: Uint32Array | null;
  /** Interleaved `tiltX0, tiltY0, …` in degrees `-90…90`, or `null`. Length `2 * count`. */
  readonly tiltsDegrees: Int8Array | null;
}

/**
 * An erased stretch of a stroke, in sample-parameter space: `i + f` is the point a fraction `f`
 * of the way from sample `i` to sample `i + 1`. `0 ≤ from < to ≤ count - 1`, except that a
 * single-sample stroke is erased by the interval `[0, 0]`.
 */
export interface CutInterval {
  readonly from: number;
  readonly to: number;
}

/** A stroke as tools and renderers see it. */
export interface Stroke {
  readonly style: StrokeStyle;
  readonly samples: StrokeSamples;
  readonly input: StrokeInput;
  /** Placement of the samples on the page, or `null` for identity. */
  readonly transform: Affine | null;
  /** Erased intervals, normalised: sorted, non-overlapping, non-empty. Empty when nothing is erased. */
  readonly cuts: readonly CutInterval[];
}

/** Channel ids of the persisted sample encoding (format specification §4.3). */
export const SAMPLE_CHANNEL = {
  POSITION: 1,
  PRESSURE: 2,
  TIME: 3,
  TILT: 4,
} as const;

/** Version byte of the sample encoding this code writes. */
export const SAMPLE_ENCODING_VERSION = 1;
/** Positions are persisted as integers in units of `1 / POSITION_QUANTUM` page units. */
export const POSITION_QUANTUM = 32;
/** Pressure is persisted as an integer `0…PRESSURE_LEVELS`. */
export const PRESSURE_LEVELS = 1023;
/**
 * Coordinates are kept within ±this many page units: the range in which a 32-bit float holds
 * `1 / POSITION_QUANTUM` steps exactly.
 */
export const MAX_COORDINATE = 500_000;
