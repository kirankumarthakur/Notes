import type { Point } from '@inkleaf/core';
import type { TimerScheduler } from './timer-scheduler';
import { SYSTEM_TIMER_SCHEDULER } from './timer-scheduler';

/** How far the pen may wander and still count as held still, in surface pixels. */
export const HOLD_RADIUS_PX = 3;
/** How long the pen must stay inside that radius. */
export const HOLD_DURATION_MS = 500;

/** How a {@link HoldDetector} is set up. */
export interface HoldDetectorOptions {
  /** Called once each time the pointer has stayed put for the whole duration. */
  readonly onHold: () => void;
  /** In the units of the points given to {@link HoldDetector.move}. Defaults to 3. */
  readonly radius?: number;
  /** Defaults to 500. */
  readonly durationMs?: number;
  /** Defaults to the platform's timers. */
  readonly scheduler?: TimerScheduler;
}

/**
 * Detects a pointer held still at the end of a stroke, the cue to snap the stroke to a shape.
 *
 * A pen at rest may send no events at all, so the hold is timed rather than derived from
 * samples: every position that leaves the circle around the current resting place moves the
 * resting place there and restarts the clock.
 */
export class HoldDetector {
  private readonly onHold: () => void;
  private readonly radius: number;
  private readonly durationMs: number;
  private readonly scheduler: TimerScheduler;
  private anchor: Point | null = null;
  private cancelTimer: (() => void) | null = null;

  constructor(options: HoldDetectorOptions) {
    this.onHold = options.onHold;
    this.radius = options.radius ?? HOLD_RADIUS_PX;
    this.durationMs = options.durationMs ?? HOLD_DURATION_MS;
    this.scheduler = options.scheduler ?? SYSTEM_TIMER_SCHEDULER;
  }

  /**
   * Reports the pointer's position. Pass surface-space points so that the radius means the
   * same on screen at every zoom.
   */
  move(point: Point): void {
    const anchor = this.anchor;
    if (anchor !== null && Math.hypot(point.x - anchor.x, point.y - anchor.y) <= this.radius) {
      return;
    }
    this.anchor = point;
    this.stopTimer();
    this.cancelTimer = this.scheduler.schedule(() => {
      this.cancelTimer = null;
      this.onHold();
    }, this.durationMs);
  }

  /** Forgets the resting place; nothing fires until the next {@link move}. Call on pen-up. */
  reset(): void {
    this.anchor = null;
    this.stopTimer();
  }

  /** Releases the pending timer. */
  destroy(): void {
    this.reset();
  }

  private stopTimer(): void {
    if (this.cancelTimer !== null) {
      this.cancelTimer();
      this.cancelTimer = null;
    }
  }
}
