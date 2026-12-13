import type { Affine } from '../geometry';

/**
 * Which instrument drew a stroke. It decides the layer and blending:
 * `highlighter` paints under text with flat width; `pen` paints over text with pressure-varied
 * width.
 */
export type StrokeTool = 'pen' | 'highlighter';

export const STROKE_TOOLS: readonly StrokeTool[] = ['pen', 'highlighter'];

/** How a stroke looks. Immutable; restyling a stroke replaces the whole style. */
export interface StrokeStyle {
  readonly tool: StrokeTool;
  /** `#rrggbbaa`, lowercase. */
  readonly color: string;
  /** Nominal width in page units at pressure 0.5. */
  readonly width: number;
}

/**
 * The raw trace of one stroke: what the pen did, before any rendering decision.
 *
 * Columnar typed arrays, all of length `count` (or `2 * count` where noted), so thousands of
 * strokes stay cheap to hold and to scan. Treat every array as read-only.
 */
export interface StrokeSamples {
  /** Number of samples; at least 1. */
  readonly count: number;
  /** Interleaved `x0, y0, x1, y1, …` in page units. Length `2 * count`. */
  readonly positions: Float32Array;
  /** Normalised pressure `0…1` per sample. `0.5` everywhere for devices without pressure. */
  readonly pressures: Float32Array;
  /** Milliseconds since the first sample, or `null` if timing was not recorded. */
  readonly timesMs: Uint32Array | null;
  /** Interleaved `tiltX0, tiltY0, …` in degrees `-90…90`, or `null`. Length `2 * count`. */
  readonly tiltsDeg: Int8Array | null;
}

/** A stroke as tools and renderers see it: style, trace and placement. */
export interface Stroke {
  readonly style: StrokeStyle;
  readonly samples: StrokeSamples;
  /** Placement of the samples on the page, or `null` for identity. */
  readonly transform: Affine | null;
}

/** Bit flags of the optional channels in the persisted sample encoding. */
export const SampleChannel = {
  Pressure: 1 << 0,
  Time: 1 << 1,
  Tilt: 1 << 2,
} as const;

/** Positions are persisted as integers in units of `1 / POSITION_QUANTUM` page units. */
export const POSITION_QUANTUM = 32;
/** Pressure is persisted as an integer `0…PRESSURE_LEVELS`. */
export const PRESSURE_LEVELS = 1023;
/** Pressure reported for input devices that have no pressure sensor. */
export const DEFAULT_PRESSURE = 0.5;
