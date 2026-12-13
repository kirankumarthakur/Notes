import type { PointerSample } from './pointer-sample';

/** How a {@link StrokeStabilizer} is set up. */
export interface StrokeStabilizerOptions {
  /**
   * Surface pixels per page unit while the stroke is drawn. Samples are in page space, but how
   * shaky a line looks — and how fast the pen is moving — is judged on screen.
   */
  readonly zoom: number;
  /**
   * Cut-off frequency of the smoothing while the pen is at rest. Lower is smoother and laggier.
   * Defaults to {@link DEFAULT_MIN_CUTOFF_HZ}.
   */
  readonly minCutoffHz?: number;
  /**
   * How much the cut-off rises per surface pixel per second of pen speed, so that fast
   * movement follows the pen. Defaults to {@link DEFAULT_CUTOFF_PER_SPEED}.
   */
  readonly cutoffPerSpeed?: number;
}

/** Light enough that slow, deliberate handwriting keeps its small shapes. */
export const DEFAULT_MIN_CUTOFF_HZ = 10;
/** At 1000 surface pixels per second the trace trails the pen by under three pixels. */
export const DEFAULT_CUTOFF_PER_SPEED = 0.05;

/** The speed estimate is itself smoothed, lightly, so one noisy interval cannot open the filter. */
const SPEED_CUTOFF_HZ = 8;
/** Assumed interval before any has been observed, and when a batch shares one timestamp. */
const FALLBACK_STEP_MS = 8;

interface FilterState {
  readonly x: number;
  readonly y: number;
  readonly rawX: number;
  readonly rawY: number;
  /** Smoothed pen speed in surface pixels per second. */
  readonly speed: number;
  readonly timeMs: number;
  readonly stepMs: number;
}

function smoothingFactor(cutoffHz: number, stepSeconds: number): number {
  const timeConstant = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + timeConstant / stepSeconds);
}

/**
 * Streaming smoothing of the incoming trace: each output position is pulled toward the raw
 * input by a factor that grows with speed, so slow movement is steadied and fast movement
 * follows the pen (a speed-adaptive low-pass filter).
 *
 * The filter is causal. A position is final the moment it is returned and no later sample
 * revises it, because wet ink is accumulate-only and the stored trace must be what was shown.
 * Only positions are smoothed; pressure, tilt and time pass through exactly as measured.
 *
 * A smoothed trace trails the pen slightly. At pen-up the tool appends the closing sample
 * unfiltered, so that the stroke ends where the pen lifted.
 */
export class StrokeStabilizer {
  private readonly zoom: number;
  private readonly minCutoffHz: number;
  private readonly cutoffPerSpeed: number;
  private state: FilterState | null = null;

  /** @throws RangeError if `zoom` or a filter constant is not a positive, finite number. */
  constructor(options: StrokeStabilizerOptions) {
    const minCutoffHz = options.minCutoffHz ?? DEFAULT_MIN_CUTOFF_HZ;
    const cutoffPerSpeed = options.cutoffPerSpeed ?? DEFAULT_CUTOFF_PER_SPEED;
    if (!(options.zoom > 0) || !Number.isFinite(options.zoom)) {
      throw new RangeError('zoom must be positive and finite');
    }
    if (!(minCutoffHz > 0) || !Number.isFinite(minCutoffHz)) {
      throw new RangeError('minCutoffHz must be positive and finite');
    }
    if (!(cutoffPerSpeed >= 0) || !Number.isFinite(cutoffPerSpeed)) {
      throw new RangeError('cutoffPerSpeed must be zero or positive, and finite');
    }
    this.zoom = options.zoom;
    this.minCutoffHz = minCutoffHz;
    this.cutoffPerSpeed = cutoffPerSpeed;
  }

  /** Takes the next raw sample of the stroke and returns its stabilised, final form. */
  push(sample: PointerSample): PointerSample {
    this.state = this.advance(this.state, sample);
    return { ...sample, x: this.state.x, y: this.state.y };
  }

  /**
   * Stabilises samples that may never happen — the predicted tail — as if they came next,
   * without advancing the filter. The result is for provisional display only.
   */
  preview(samples: readonly PointerSample[]): PointerSample[] {
    let state = this.state;
    const stabilized: PointerSample[] = [];
    for (const sample of samples) {
      state = this.advance(state, sample);
      stabilized.push({ ...sample, x: state.x, y: state.y });
    }
    return stabilized;
  }

  /** Forgets the stroke; the next sample pushed starts a new one. */
  reset(): void {
    this.state = null;
  }

  private advance(state: FilterState | null, sample: PointerSample): FilterState {
    if (state === null) {
      return {
        x: sample.x,
        y: sample.y,
        rawX: sample.x,
        rawY: sample.y,
        speed: 0,
        timeMs: sample.timeMs,
        stepMs: FALLBACK_STEP_MS,
      };
    }
    const elapsedMs = sample.timeMs - state.timeMs;
    // Coalesced samples can share a timestamp; they still arrived one device interval apart.
    const stepMs = elapsedMs > 0 && Number.isFinite(elapsedMs) ? elapsedMs : state.stepMs;
    const stepSeconds = stepMs / 1000;

    const rawDistancePx = Math.hypot(sample.x - state.rawX, sample.y - state.rawY) * this.zoom;
    const rawSpeed = rawDistancePx / stepSeconds;
    const speed =
      state.speed + smoothingFactor(SPEED_CUTOFF_HZ, stepSeconds) * (rawSpeed - state.speed);

    const cutoffHz = this.minCutoffHz + this.cutoffPerSpeed * speed;
    const factor = smoothingFactor(cutoffHz, stepSeconds);
    return {
      x: state.x + factor * (sample.x - state.x),
      y: state.y + factor * (sample.y - state.y),
      rawX: sample.x,
      rawY: sample.y,
      speed,
      timeMs: Math.max(state.timeMs, sample.timeMs),
      stepMs,
    };
  }
}
