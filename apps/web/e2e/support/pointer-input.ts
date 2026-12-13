import type { CDPSession, Page } from '@playwright/test';

/**
 * Trusted pen, touch and mouse input for end-to-end tests.
 *
 * `page.mouse` can only be a mouse, and `dispatchEvent(new PointerEvent(…))` produces untrusted
 * events that cannot be pointer-captured. The DevTools protocol's input domain produces real
 * pointer events with `pointerType: 'pen'`, pressure, tilt and hardware buttons — the same
 * events a stylus generates.
 *
 * All coordinates are viewport (client) CSS pixels.
 */

export interface PenPoint {
  readonly x: number;
  readonly y: number;
  /** 0…1. Defaults to 0.5. */
  readonly pressure?: number;
}

export interface PenStrokeOptions {
  /** `tip` draws; `barrel` holds the side button; `eraser` is the pen's eraser end. */
  readonly mode?: 'tip' | 'barrel' | 'eraser';
  /** Milliseconds to wait between samples, so speed-dependent behaviour sees real time pass. */
  readonly sampleIntervalMs?: number;
  /** Milliseconds to hold still on the last sample before lifting (triggers hold-to-snap). */
  readonly holdBeforeLiftMs?: number;
  readonly tiltX?: number;
  readonly tiltY?: number;
}

const BUTTONS_BY_MODE = {
  tip: { button: 'left', buttons: 1 },
  barrel: { button: 'right', buttons: 2 },
  // Chromium has no named eraser button in this protocol; `forward` + bit 32 is what a pen's
  // eraser end reports as `event.buttons`.
  eraser: { button: 'forward', buttons: 32 },
} as const;

export class PointerInput {
  private constructor(
    private readonly page: Page,
    private readonly session: CDPSession,
  ) {}

  static async attach(page: Page): Promise<PointerInput> {
    return new PointerInput(page, await page.context().newCDPSession(page));
  }

  /** Draws one pen stroke through the given points: down on the first, up on the last. */
  async penStroke(points: readonly PenPoint[], options: PenStrokeOptions = {}): Promise<void> {
    const [first, ...rest] = points;
    if (first === undefined) {
      throw new RangeError('A pen stroke needs at least one point');
    }
    const { button, buttons } = BUTTONS_BY_MODE[options.mode ?? 'tip'];
    const common = {
      pointerType: 'pen' as const,
      button,
      clickCount: 1,
      tiltX: options.tiltX ?? 0,
      tiltY: options.tiltY ?? 0,
    };
    await this.session.send('Input.dispatchMouseEvent', {
      ...common,
      type: 'mousePressed',
      x: first.x,
      y: first.y,
      buttons,
      force: first.pressure ?? 0.5,
    });
    let last = first;
    for (const point of rest) {
      if (options.sampleIntervalMs !== undefined) {
        await this.page.waitForTimeout(options.sampleIntervalMs);
      }
      await this.session.send('Input.dispatchMouseEvent', {
        ...common,
        type: 'mouseMoved',
        x: point.x,
        y: point.y,
        buttons,
        force: point.pressure ?? 0.5,
      });
      last = point;
    }
    if (options.holdBeforeLiftMs !== undefined) {
      await this.page.waitForTimeout(options.holdBeforeLiftMs);
    }
    await this.session.send('Input.dispatchMouseEvent', {
      ...common,
      type: 'mouseReleased',
      x: last.x,
      y: last.y,
      buttons: 0,
      force: 0,
    });
  }

  /** A straight pen stroke with `steps` evenly spaced samples and constant pressure. */
  async penLine(
    from: PenPoint,
    to: PenPoint,
    options: PenStrokeOptions & { steps?: number } = {},
  ): Promise<void> {
    const steps = options.steps ?? 12;
    const pressure = from.pressure ?? 0.5;
    const points: PenPoint[] = [];
    for (let step = 0; step <= steps; step += 1) {
      const ratio = step / steps;
      points.push({
        x: from.x + (to.x - from.x) * ratio,
        y: from.y + (to.y - from.y) * ratio,
        pressure,
      });
    }
    await this.penStroke(points, options);
  }

  /** One finger dragged along the given points. */
  async touchDrag(points: readonly { x: number; y: number }[]): Promise<void> {
    const [first, ...rest] = points;
    if (first === undefined) {
      throw new RangeError('A touch drag needs at least one point');
    }
    await this.session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: first.x, y: first.y, id: 1 }],
    });
    for (const point of rest) {
      await this.session.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: point.x, y: point.y, id: 1 }],
      });
    }
    await this.session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }

  /**
   * A two-finger pinch centred on `center`: the fingers start `startDistance` apart and end
   * `endDistance` apart (larger end distance zooms in).
   */
  async pinch(
    center: { x: number; y: number },
    startDistance: number,
    endDistance: number,
    steps = 8,
  ): Promise<void> {
    const touchPointsAt = (distance: number) => [
      { x: center.x - distance / 2, y: center.y, id: 1 },
      { x: center.x + distance / 2, y: center.y, id: 2 },
    ];
    await this.session.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: touchPointsAt(startDistance),
    });
    for (let step = 1; step <= steps; step += 1) {
      const distance = startDistance + ((endDistance - startDistance) * step) / steps;
      await this.session.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: touchPointsAt(distance),
      });
    }
    await this.session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
}
