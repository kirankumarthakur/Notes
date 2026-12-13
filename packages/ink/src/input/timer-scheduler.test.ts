import { describe, expect, it } from 'vitest';
import { ManualTimerScheduler } from './timer-scheduler';

describe('ManualTimerScheduler', () => {
  it('fires timers in due order as the clock advances', () => {
    const scheduler = new ManualTimerScheduler();
    const fired: string[] = [];
    scheduler.schedule(() => fired.push('late'), 300);
    scheduler.schedule(() => fired.push('early'), 100);
    scheduler.schedule(() => fired.push('early-second'), 100);

    scheduler.advance(99);
    expect(fired).toEqual([]);
    scheduler.advance(1);
    expect(fired).toEqual(['early', 'early-second']);
    scheduler.advance(500);
    expect(fired).toEqual(['early', 'early-second', 'late']);
    expect(scheduler.nowMs).toBe(600);
    expect(scheduler.pendingCount).toBe(0);
  });

  it('does not fire a cancelled timer', () => {
    const scheduler = new ManualTimerScheduler();
    let fireCount = 0;
    const cancel = scheduler.schedule(() => {
      fireCount += 1;
    }, 50);
    cancel();
    scheduler.advance(100);
    expect(fireCount).toBe(0);
    cancel();
  });

  it('fires a timer scheduled by a callback when it falls inside the advanced span', () => {
    const scheduler = new ManualTimerScheduler();
    const firedAtMs: number[] = [];
    scheduler.schedule(() => {
      firedAtMs.push(scheduler.nowMs);
      scheduler.schedule(() => firedAtMs.push(scheduler.nowMs), 20);
    }, 10);
    scheduler.advance(40);
    expect(firedAtMs).toEqual([10, 30]);
  });
});
