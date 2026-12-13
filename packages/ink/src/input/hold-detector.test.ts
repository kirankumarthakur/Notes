import { describe, expect, it } from 'vitest';
import { HoldDetector } from './hold-detector';
import { ManualTimerScheduler } from './timer-scheduler';

function createDetector(): {
  detector: HoldDetector;
  scheduler: ManualTimerScheduler;
  holds: number[];
} {
  const scheduler = new ManualTimerScheduler();
  const holds: number[] = [];
  const detector = new HoldDetector({ onHold: () => holds.push(scheduler.nowMs), scheduler });
  return { detector, scheduler, holds };
}

describe('HoldDetector', () => {
  it('fires after the pointer has rested for the whole duration, with no further events', () => {
    const { detector, scheduler, holds } = createDetector();
    detector.move({ x: 10, y: 10 });
    scheduler.advance(499);
    expect(holds).toEqual([]);
    scheduler.advance(1);
    expect(holds).toEqual([500]);
  });

  it('tolerates jitter inside the radius without restarting the clock', () => {
    const { detector, scheduler, holds } = createDetector();
    detector.move({ x: 10, y: 10 });
    scheduler.advance(300);
    detector.move({ x: 12, y: 11 });
    detector.move({ x: 8, y: 9 });
    scheduler.advance(200);
    expect(holds).toEqual([500]);
  });

  it('restarts the clock from the new place when the pointer leaves the radius', () => {
    const { detector, scheduler, holds } = createDetector();
    detector.move({ x: 0, y: 0 });
    scheduler.advance(400);
    detector.move({ x: 4, y: 0 });
    scheduler.advance(400);
    expect(holds).toEqual([]);
    scheduler.advance(100);
    expect(holds).toEqual([900]);
  });

  it('does not fire while the pointer keeps moving', () => {
    const { detector, scheduler, holds } = createDetector();
    for (let step = 0; step < 100; step += 1) {
      detector.move({ x: step * 5, y: 0 });
      scheduler.advance(16);
    }
    expect(holds).toEqual([]);
    expect(scheduler.pendingCount).toBe(1);
  });

  it('fires once per hold and again after the pointer has moved on and rested', () => {
    const { detector, scheduler, holds } = createDetector();
    detector.move({ x: 0, y: 0 });
    scheduler.advance(2000);
    detector.move({ x: 1, y: 1 });
    scheduler.advance(2000);
    expect(holds).toEqual([500]);
    detector.move({ x: 50, y: 0 });
    scheduler.advance(500);
    expect(holds).toEqual([500, 4500]);
  });

  it('fires nothing after reset or destroy', () => {
    const { detector, scheduler, holds } = createDetector();
    detector.move({ x: 0, y: 0 });
    detector.reset();
    scheduler.advance(1000);
    detector.move({ x: 0, y: 0 });
    detector.destroy();
    scheduler.advance(1000);
    expect(holds).toEqual([]);
    expect(scheduler.pendingCount).toBe(0);
  });

  it('honours a custom radius and duration', () => {
    const scheduler = new ManualTimerScheduler();
    let holdCount = 0;
    const detector = new HoldDetector({
      onHold: () => {
        holdCount += 1;
      },
      radius: 10,
      durationMs: 100,
      scheduler,
    });
    detector.move({ x: 0, y: 0 });
    detector.move({ x: 9, y: 0 });
    scheduler.advance(100);
    expect(holdCount).toBe(1);
  });
});
