import type { Point } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import type { Viewport } from '../viewport';
import { MAX_ZOOM, MIN_ZOOM, pageToSurface, surfaceToPage } from '../viewport';
import type { WheelData } from './gesture-recognizer';
import { applyWheel, GestureRecognizer, isZoomWheel } from './gesture-recognizer';

const VIEWPORT: Viewport = {
  pageOriginX: 100,
  pageOriginY: 200,
  zoom: 2,
  surfaceWidth: 800,
  surfaceHeight: 600,
};

function expectPointClose(actual: Point, expected: Point): void {
  expect(actual.x).toBeCloseTo(expected.x, 9);
  expect(actual.y).toBeCloseTo(expected.y, 9);
}

function expectViewportClose(actual: Viewport, expected: Viewport): void {
  expect(actual.zoom).toBeCloseTo(expected.zoom, 9);
  expect(actual.pageOriginX).toBeCloseTo(expected.pageOriginX, 9);
  expect(actual.pageOriginY).toBeCloseTo(expected.pageOriginY, 9);
}

function wheel(overrides: Partial<WheelData> = {}): WheelData {
  return {
    deltaX: 0,
    deltaY: 0,
    deltaMode: 0,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...overrides,
  };
}

describe('GestureRecognizer', () => {
  it('pans with one finger: the page point under the finger stays under it', () => {
    const recognizer = new GestureRecognizer();
    const start = { x: 300, y: 300 };
    const grabbed = surfaceToPage(VIEWPORT, start);
    recognizer.begin(VIEWPORT, [{ pointerId: 1, surfacePoint: start }]);

    const viewport = recognizer.movePointer(1, { x: 340, y: 270 });
    expect(viewport.zoom).toBe(2);
    expectPointClose(pageToSurface(viewport, grabbed), { x: 340, y: 270 });
    expect(recognizer.end()).toEqual(viewport);
    expect(recognizer.isActive).toBe(false);
  });

  it('pinches with two fingers about their centroid', () => {
    const recognizer = new GestureRecognizer();
    recognizer.begin(VIEWPORT, [
      { pointerId: 1, surfacePoint: { x: 300, y: 300 } },
      { pointerId: 2, surfacePoint: { x: 500, y: 300 } },
    ]);
    const pinned = surfaceToPage(VIEWPORT, { x: 400, y: 300 });

    recognizer.movePointer(1, { x: 200, y: 300 });
    const viewport = recognizer.movePointer(2, { x: 600, y: 300 });
    expect(viewport.zoom).toBeCloseTo(4, 9);
    expectPointClose(pageToSurface(viewport, pinned), { x: 400, y: 300 });
  });

  it('pans and pinches together', () => {
    const recognizer = new GestureRecognizer();
    recognizer.begin(VIEWPORT, [
      { pointerId: 1, surfacePoint: { x: 300, y: 300 } },
      { pointerId: 2, surfacePoint: { x: 500, y: 300 } },
    ]);
    const pinned = surfaceToPage(VIEWPORT, { x: 400, y: 300 });
    recognizer.movePointer(1, { x: 350, y: 400 });
    const viewport = recognizer.movePointer(2, { x: 450, y: 400 });
    expect(viewport.zoom).toBeCloseTo(1, 9);
    expectPointClose(pageToSurface(viewport, pinned), { x: 400, y: 400 });
  });

  it('clamps the zoom and does not drift when the fingers return', () => {
    const recognizer = new GestureRecognizer();
    recognizer.begin(VIEWPORT, [
      { pointerId: 1, surfacePoint: { x: 390, y: 300 } },
      { pointerId: 2, surfacePoint: { x: 410, y: 300 } },
    ]);
    recognizer.movePointer(1, { x: 0, y: 300 });
    expect(recognizer.movePointer(2, { x: 800, y: 300 }).zoom).toBe(MAX_ZOOM);
    recognizer.movePointer(1, { x: 390, y: 300 });
    const back = recognizer.movePointer(2, { x: 410, y: 300 });
    expect(back.zoom).toBeCloseTo(VIEWPORT.zoom, 9);
    expect(back.pageOriginX).toBeCloseTo(VIEWPORT.pageOriginX, 9);
    expect(back.pageOriginY).toBeCloseTo(VIEWPORT.pageOriginY, 9);
  });

  it('does not zoom from the noise of two fingers that are almost touching', () => {
    const recognizer = new GestureRecognizer();
    recognizer.begin(VIEWPORT, [
      { pointerId: 1, surfacePoint: { x: 400, y: 300 } },
      { pointerId: 2, surfacePoint: { x: 401, y: 300 } },
    ]);
    expect(recognizer.movePointer(2, { x: 405, y: 300 }).zoom).toBe(2);
  });

  it('does not jump when a second finger joins or one lifts', () => {
    const recognizer = new GestureRecognizer();
    recognizer.begin(VIEWPORT, [{ pointerId: 1, surfacePoint: { x: 300, y: 300 } }]);
    const panned = recognizer.movePointer(1, { x: 320, y: 300 });

    recognizer.changePointers([
      { pointerId: 1, surfacePoint: { x: 320, y: 300 } },
      { pointerId: 2, surfacePoint: { x: 600, y: 500 } },
    ]);
    expectViewportClose(recognizer.movePointer(2, { x: 600, y: 500 }), panned);

    const pinched = recognizer.movePointer(2, { x: 700, y: 560 });
    expect(pinched.zoom).toBeGreaterThan(2);

    recognizer.changePointers([{ pointerId: 2, surfacePoint: { x: 700, y: 560 } }]);
    expectViewportClose(recognizer.movePointer(2, { x: 700, y: 560 }), pinched);
    const pannedAgain = recognizer.movePointer(2, { x: 710, y: 560 });
    expect(pannedAgain.zoom).toBeCloseTo(pinched.zoom, 9);
    expect(pannedAgain.pageOriginX).toBeCloseTo(pinched.pageOriginX - 10 / pinched.zoom, 9);
  });

  it('ignores a pointer that is not part of the gesture', () => {
    const recognizer = new GestureRecognizer();
    recognizer.begin(VIEWPORT, [{ pointerId: 1, surfacePoint: { x: 300, y: 300 } }]);
    expect(recognizer.movePointer(9, { x: 0, y: 0 })).toEqual(VIEWPORT);
  });

  it('returns the viewport the gesture began with when cancelled', () => {
    const recognizer = new GestureRecognizer();
    recognizer.begin(VIEWPORT, [{ pointerId: 1, surfacePoint: { x: 300, y: 300 } }]);
    recognizer.movePointer(1, { x: 100, y: 100 });
    recognizer.changePointers([
      { pointerId: 1, surfacePoint: { x: 100, y: 100 } },
      { pointerId: 2, surfacePoint: { x: 200, y: 200 } },
    ]);
    recognizer.movePointer(2, { x: 400, y: 400 });
    expect(recognizer.cancel()).toEqual(VIEWPORT);
    expect(recognizer.isActive).toBe(false);
  });

  it('refuses to move, end or cancel without a gesture', () => {
    const recognizer = new GestureRecognizer();
    expect(() => recognizer.movePointer(1, { x: 0, y: 0 })).toThrow(RangeError);
    expect(() => recognizer.end()).toThrow(RangeError);
    expect(() => recognizer.cancel()).toThrow(RangeError);
    recognizer.changePointers([]);
    expect(recognizer.isActive).toBe(false);
  });
});

describe('applyWheel', () => {
  const anchor = { x: 250, y: 150 };

  it('scrolls on a plain wheel', () => {
    const viewport = applyWheel(VIEWPORT, wheel({ deltaX: 10, deltaY: 40 }), anchor);
    expect(viewport.zoom).toBe(2);
    expect(viewport.pageOriginX).toBe(105);
    expect(viewport.pageOriginY).toBe(220);
  });

  it('scrolls sideways when shift turns a vertical wheel', () => {
    const viewport = applyWheel(VIEWPORT, wheel({ deltaY: 40, shiftKey: true }), anchor);
    expect(viewport.pageOriginX).toBe(120);
    expect(viewport.pageOriginY).toBe(200);
  });

  it('converts line and page deltas to pixels', () => {
    expect(applyWheel(VIEWPORT, wheel({ deltaY: 3, deltaMode: 1 }), anchor).pageOriginY).toBe(224);
    expect(applyWheel(VIEWPORT, wheel({ deltaY: 1, deltaMode: 2 }), anchor).pageOriginY).toBe(500);
  });

  it('zooms at the pointer with ctrl or ⌘, and for a trackpad pinch', () => {
    const pinned = surfaceToPage(VIEWPORT, anchor);
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
      expect(isZoomWheel(wheel(modifier))).toBe(true);
      const zoomedIn = applyWheel(VIEWPORT, wheel({ deltaY: -10, ...modifier }), anchor);
      expect(zoomedIn.zoom).toBeCloseTo(2 * Math.exp(0.1), 9);
      expectPointClose(pageToSurface(zoomedIn, pinned), anchor);
    }
    expect(applyWheel(VIEWPORT, wheel({ deltaY: 10, ctrlKey: true }), anchor).zoom).toBeLessThan(2);
    expect(isZoomWheel(wheel())).toBe(false);
  });

  it('caps the zoom change of one mouse-wheel notch and stays inside the zoom range', () => {
    const notch = applyWheel(VIEWPORT, wheel({ deltaY: -100, ctrlKey: true }), anchor);
    expect(notch.zoom).toBeCloseTo(2 * Math.exp(0.25), 9);

    let viewport = VIEWPORT;
    for (let count = 0; count < 100; count += 1) {
      viewport = applyWheel(viewport, wheel({ deltaY: 100, ctrlKey: true }), anchor);
    }
    expect(viewport.zoom).toBe(MIN_ZOOM);
  });

  it('ignores non-finite deltas', () => {
    expect(applyWheel(VIEWPORT, wheel({ deltaY: Number.NaN }), anchor)).toEqual(VIEWPORT);
  });
});
