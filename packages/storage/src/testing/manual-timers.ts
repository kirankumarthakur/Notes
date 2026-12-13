interface PendingTimeout {
  readonly dueAtMs: number;
  readonly order: number;
  readonly callback: () => void;
}

/**
 * A clock and timer queue that only move when a test says so. Pass `now` and `scheduleTimeout`
 * to the code under test; neither depends on `this`.
 */
export class ManualTimers {
  private currentTimeMs: number;
  private nextOrder = 0;
  private readonly pending = new Set<PendingTimeout>();

  constructor(startTimeMs = 1_700_000_000_000) {
    this.currentTimeMs = startTimeMs;
  }

  readonly now = (): number => this.currentTimeMs;

  readonly scheduleTimeout = (callback: () => void, delayMs: number): (() => void) => {
    const timeout = { dueAtMs: this.currentTimeMs + delayMs, order: this.nextOrder, callback };
    this.nextOrder += 1;
    this.pending.add(timeout);
    return () => {
      this.pending.delete(timeout);
    };
  };

  /** Timeouts scheduled and neither fired nor cancelled. */
  get pendingCount(): number {
    return this.pending.size;
  }

  /** Milliseconds until the earliest pending timeout, or `null` when there is none. */
  get nextDelayMs(): number | null {
    const next = this.earliest();
    return next === null ? null : next.dueAtMs - this.currentTimeMs;
  }

  /**
   * Moves time forward, firing each timeout that falls due, in order. After each one, and at the
   * end, waits for the asynchronous work it started to settle.
   */
  async advance(durationMs: number): Promise<void> {
    const targetTimeMs = this.currentTimeMs + durationMs;
    for (let next = this.earliest(); next !== null && next.dueAtMs <= targetTimeMs;) {
      this.pending.delete(next);
      this.currentTimeMs = next.dueAtMs;
      next.callback();
      await settle();
      next = this.earliest();
    }
    this.currentTimeMs = targetTimeMs;
    await settle();
  }

  private earliest(): PendingTimeout | null {
    let earliest: PendingTimeout | null = null;
    for (const timeout of this.pending) {
      const isEarlier =
        earliest === null ||
        timeout.dueAtMs < earliest.dueAtMs ||
        (timeout.dueAtMs === earliest.dueAtMs && timeout.order < earliest.order);
      if (isEarlier) {
        earliest = timeout;
      }
    }
    return earliest;
  }
}

/** Lets promise chains over in-memory adapters run to completion: one real macrotask. */
function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
