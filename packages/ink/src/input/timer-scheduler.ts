/**
 * The port through which the input state machines wait for time to pass, so that their timing
 * is testable without real delays.
 */
export interface TimerScheduler {
  /**
   * Calls `callback` once, `delayMs` from now, unless the returned function is called first.
   * Cancelling a timer that already fired is harmless.
   */
  schedule(callback: () => void, delayMs: number): () => void;
}

/** The scheduler backed by the platform's `setTimeout`. */
export const SYSTEM_TIMER_SCHEDULER: TimerScheduler = {
  schedule(callback, delayMs) {
    const handle = setTimeout(callback, delayMs);
    return () => {
      clearTimeout(handle);
    };
  },
};

interface PendingTimer {
  readonly dueMs: number;
  readonly sequence: number;
  readonly callback: () => void;
}

/**
 * A scheduler whose clock moves only when told to: the in-memory adapter of
 * {@link TimerScheduler} for tests.
 */
export class ManualTimerScheduler implements TimerScheduler {
  private currentMs = 0;
  private nextSequence = 0;
  private pending: PendingTimer[] = [];

  /** Milliseconds advanced so far. */
  get nowMs(): number {
    return this.currentMs;
  }

  /** Number of timers scheduled and neither fired nor cancelled. */
  get pendingCount(): number {
    return this.pending.length;
  }

  schedule(callback: () => void, delayMs: number): () => void {
    const timer: PendingTimer = {
      dueMs: this.currentMs + Math.max(0, delayMs),
      sequence: this.nextSequence,
      callback,
    };
    this.nextSequence += 1;
    this.pending.push(timer);
    return () => {
      this.pending = this.pending.filter((entry) => entry !== timer);
    };
  }

  /**
   * Moves the clock forward, firing every timer that falls due in the order it is due. Timers
   * scheduled by a callback fire too if they fall inside the advanced span.
   */
  advance(durationMs: number): void {
    const targetMs = this.currentMs + Math.max(0, durationMs);
    for (;;) {
      let next: PendingTimer | undefined;
      for (const timer of this.pending) {
        const isEarlier =
          next === undefined ||
          timer.dueMs < next.dueMs ||
          (timer.dueMs === next.dueMs && timer.sequence < next.sequence);
        if (timer.dueMs <= targetMs && isEarlier) {
          next = timer;
        }
      }
      if (next === undefined) {
        break;
      }
      const due = next;
      this.pending = this.pending.filter((entry) => entry !== due);
      this.currentMs = due.dueMs;
      due.callback();
    }
    this.currentMs = targetMs;
  }
}
