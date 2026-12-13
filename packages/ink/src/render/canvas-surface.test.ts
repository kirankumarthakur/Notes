import { describe, expect, it } from 'vitest';
import { RecordingCanvas } from '../testing/recording-canvas';
import type { Viewport } from '../viewport';
import {
  CanvasSurface,
  INK_MEMORY_BUDGET_PIXELS,
  planCanvasSize,
  resolutionScaleForBudget,
  surfaceSizeFromCss,
} from './canvas-surface';
import type { DrawingContext, SurfaceCanvas } from './drawing-context';

const VIEWPORT: Viewport = {
  pageOriginX: 100,
  pageOriginY: 50,
  zoom: 2,
  surfaceWidth: 400,
  surfaceHeight: 300,
};

// Compile-time proof that the browser's own types fit the engine's subset of them.
export function acceptsBrowserTypes(
  element: HTMLCanvasElement,
  offscreen: OffscreenCanvas,
  context: CanvasRenderingContext2D,
): [SurfaceCanvas, SurfaceCanvas, DrawingContext] {
  return [element, offscreen, context];
}

describe('surfaceSizeFromCss', () => {
  it('rounds CSS size times the device pixel ratio', () => {
    expect(surfaceSizeFromCss(400, 300, 2)).toEqual({
      cssWidth: 400,
      cssHeight: 300,
      deviceWidth: 800,
      deviceHeight: 600,
    });
    expect(surfaceSizeFromCss(333.3, 200.7, 1.5)).toMatchObject({
      deviceWidth: 500,
      deviceHeight: 301,
    });
  });

  it('treats a missing or broken ratio as 1 and a broken size as empty', () => {
    expect(surfaceSizeFromCss(100, 50, Number.NaN)).toMatchObject({
      deviceWidth: 100,
      deviceHeight: 50,
    });
    expect(surfaceSizeFromCss(-5, Number.NaN, 2)).toEqual({
      cssWidth: 0,
      cssHeight: 0,
      deviceWidth: 0,
      deviceHeight: 0,
    });
  });
});

describe('memory budget', () => {
  it('leaves canvases that fit at full resolution', () => {
    expect(resolutionScaleForBudget(2_000, 1_000, 5)).toBe(1);
    expect(
      planCanvasSize(
        { cssWidth: 1_000, cssHeight: 500, deviceWidth: 2_000, deviceHeight: 1_000 },
        5,
      ),
    ).toEqual({ cssWidth: 1_000, cssHeight: 500, pixelWidth: 2_000, pixelHeight: 1_000 });
  });

  it('allows exactly the budget', () => {
    expect(resolutionScaleForBudget(6_000, 4_000, 1)).toBe(1);
    expect(INK_MEMORY_BUDGET_PIXELS).toBe(24_000_000);
  });

  it('shrinks every canvas by the same factor until the stack fits', () => {
    // A 5K display: 5120 × 2880 is 14.7 megapixels per canvas, 73.7 for five.
    const surface = { cssWidth: 2_560, cssHeight: 1_440, deviceWidth: 5_120, deviceHeight: 2_880 };
    const size = planCanvasSize(surface, 5);
    expect(size.pixelWidth * size.pixelHeight * 5).toBeLessThanOrEqual(INK_MEMORY_BUDGET_PIXELS);
    // No more was given up than rounding down to whole pixels costs.
    expect((size.pixelWidth + 1) * (size.pixelHeight + 1) * 5).toBeGreaterThan(
      INK_MEMORY_BUDGET_PIXELS,
    );
    expect(size.pixelWidth / size.pixelHeight).toBeCloseTo(5_120 / 2_880, 2);
    expect(size.cssWidth).toBe(2_560);
    expect(size.cssHeight).toBe(1_440);
  });

  it('degrades gradually as more canvases share the budget', () => {
    const surface = { cssWidth: 2_000, cssHeight: 2_000, deviceWidth: 4_000, deviceHeight: 4_000 };
    let previousWidth = Number.POSITIVE_INFINITY;
    for (let canvasCount = 1; canvasCount <= 8; canvasCount += 1) {
      const size = planCanvasSize(surface, canvasCount);
      expect(size.pixelWidth).toBeLessThanOrEqual(previousWidth);
      expect(size.pixelWidth * size.pixelHeight * canvasCount).toBeLessThanOrEqual(
        INK_MEMORY_BUDGET_PIXELS,
      );
      expect(size.pixelWidth).toBeGreaterThan(1_000);
      previousWidth = size.pixelWidth;
    }
  });

  it('honours a custom budget and never plans a canvas of no pixels for a visible surface', () => {
    const surface = { cssWidth: 100, cssHeight: 100, deviceWidth: 100, deviceHeight: 100 };
    expect(planCanvasSize(surface, 1, 2_500)).toMatchObject({ pixelWidth: 50, pixelHeight: 50 });
    expect(planCanvasSize(surface, 4, 1)).toMatchObject({ pixelWidth: 1, pixelHeight: 1 });
  });

  it('plans an empty canvas for an empty surface', () => {
    expect(
      planCanvasSize({ cssWidth: 0, cssHeight: 300, deviceWidth: 0, deviceHeight: 600 }, 5),
    ).toEqual({ cssWidth: 0, cssHeight: 300, pixelWidth: 0, pixelHeight: 0 });
  });

  it('rejects a canvas count or budget that makes no sense', () => {
    expect(() => resolutionScaleForBudget(100, 100, 0)).toThrow(RangeError);
    expect(() => resolutionScaleForBudget(100, 100, 1.5)).toThrow(RangeError);
    expect(() => resolutionScaleForBudget(100, 100, 1, 0)).toThrow(RangeError);
  });
});

describe('CanvasSurface', () => {
  it('asks the canvas for a 2D context with the given settings', () => {
    const canvas = new RecordingCanvas();
    const surface = new CanvasSurface(canvas, { desynchronized: true });
    expect(surface.context).toBe(canvas.context);
    expect(canvas.contextSettings).toEqual({ desynchronized: true });
  });

  it('refuses a canvas without a 2D context', () => {
    const canvas: SurfaceCanvas = { width: 0, height: 0, getContext: () => null };
    expect(() => new CanvasSurface(canvas)).toThrow(TypeError);
  });

  it('sizes the bitmap in device pixels and reports when it was wiped', () => {
    const canvas = new RecordingCanvas();
    const surface = new CanvasSurface(canvas);
    const size = { cssWidth: 400, cssHeight: 300, pixelWidth: 800, pixelHeight: 600 };

    expect(surface.resize(size)).toBe(true);
    expect([canvas.width, canvas.height]).toEqual([800, 600]);
    expect(surface.size).toEqual(size);
    const generation = surface.bitmapGeneration;

    canvas.takeOperations();
    expect(surface.resize({ ...size })).toBe(false);
    expect(surface.bitmapGeneration).toBe(generation);
    expect(canvas.operations).toEqual([]);

    expect(surface.resize({ ...size, pixelWidth: 801 })).toBe(true);
    expect(surface.bitmapGeneration).toBeGreaterThan(generation);
    expect(canvas.width).toBe(801);
  });

  it('wipes the bitmap when only its scale changes', () => {
    const canvas = new RecordingCanvas();
    const surface = new CanvasSurface(canvas);
    surface.resize({ cssWidth: 400, cssHeight: 300, pixelWidth: 800, pixelHeight: 600 });
    const generation = surface.bitmapGeneration;
    canvas.takeOperations();

    expect(
      surface.resize({ cssWidth: 800, cssHeight: 600, pixelWidth: 800, pixelHeight: 600 }),
    ).toBe(true);

    expect(surface.bitmapGeneration).toBeGreaterThan(generation);
    expect(canvas.operationsOf('resize')).toEqual([]);
    expect(canvas.operationsOf('clearRect').map((operation) => operation.rect)).toEqual([
      { x: 0, y: 0, width: 800, height: 600 },
    ]);
  });

  it('rejects a bitmap size that is not a whole number of pixels', () => {
    const surface = new CanvasSurface(new RecordingCanvas());
    expect(() =>
      surface.resize({ cssWidth: 10, cssHeight: 10, pixelWidth: 10.5, pixelHeight: 10 }),
    ).toThrow(RangeError);
    expect(() =>
      surface.resize({ cssWidth: 10, cssHeight: 10, pixelWidth: 10, pixelHeight: -1 }),
    ).toThrow(RangeError);
  });

  it('derives the scale from the actual bitmap, per axis', () => {
    const surface = new CanvasSurface(new RecordingCanvas());
    expect(surface.pixelsPerCssPixelX).toBe(1);
    // 333.3 CSS pixels at a ratio of 1.5 is 499.95 device pixels; the browser gave 500.
    surface.resize({ cssWidth: 333.3, cssHeight: 200, pixelWidth: 500, pixelHeight: 301 });
    expect(surface.pixelsPerCssPixelX).toBeCloseTo(500 / 333.3, 12);
    expect(surface.pixelsPerCssPixelY).toBeCloseTo(301 / 200, 12);
  });

  it('maps page units to bitmap pixels through the viewport', () => {
    const canvas = new RecordingCanvas();
    const surface = new CanvasSurface(canvas);
    surface.resize({ cssWidth: 400, cssHeight: 300, pixelWidth: 600, pixelHeight: 450 });

    expect(surface.viewportTransform(VIEWPORT)).toEqual([3, 0, 0, 3, -300, -150]);
    surface.applyViewportTransform(VIEWPORT);
    canvas.context.fillRect(100, 50, 1, 1);
    surface.applySurfaceTransform();
    canvas.context.fillRect(0, 0, 1, 1);
    surface.applyPixelTransform();
    canvas.context.fillRect(0, 0, 1, 1);
    expect(canvas.operationsOf('fillRect').map((operation) => operation.transform)).toEqual([
      [3, 0, 0, 3, -300, -150],
      [1.5, 0, 0, 1.5, 0, 0],
      [1, 0, 0, 1, 0, 0],
    ]);
  });

  it('snaps a page rectangle outward to whole pixels, pads it and clips it to the bitmap', () => {
    const surface = new CanvasSurface(new RecordingCanvas());
    surface.resize({ cssWidth: 400, cssHeight: 300, pixelWidth: 600, pixelHeight: 450 });

    // Page (110.1 … 120.2) × 3 − 300 = pixels 30.3 … 60.6.
    expect(
      surface.pageRectToPixels(VIEWPORT, { x: 110.1, y: 60.1, width: 10.1, height: 10.1 }),
    ).toEqual({ x: 30, y: 30, width: 31, height: 31 });
    expect(
      surface.pageRectToPixels(VIEWPORT, { x: 110.1, y: 60.1, width: 10.1, height: 10.1 }, 1),
    ).toEqual({ x: 29, y: 29, width: 33, height: 33 });
    // Pixels 30.6 … 60.3: outward even where rounding would go inward.
    expect(
      surface.pageRectToPixels(VIEWPORT, { x: 110.2, y: 60.2, width: 9.9, height: 9.9 }),
    ).toEqual({ x: 30, y: 30, width: 31, height: 31 });
    expect(surface.pageRectToPixels(VIEWPORT, { x: 0, y: 0, width: 110, height: 60 }, 1)).toEqual({
      x: 0,
      y: 0,
      width: 31,
      height: 31,
    });
    expect(surface.pageRectToPixels(VIEWPORT, { x: 290, y: 190, width: 500, height: 500 })).toEqual(
      { x: 570, y: 420, width: 30, height: 30 },
    );
    expect(
      surface.pageRectToPixels(VIEWPORT, { x: 1_000, y: 1_000, width: 10, height: 10 }, 1),
    ).toBeNull();
    expect(
      surface.pageRectToPixels(VIEWPORT, { x: Number.NaN, y: 0, width: 10, height: 10 }),
    ).toBeNull();
  });

  it('maps pixels back to the page rectangle they show', () => {
    const surface = new CanvasSurface(new RecordingCanvas());
    surface.resize({ cssWidth: 400, cssHeight: 300, pixelWidth: 600, pixelHeight: 450 });
    expect(surface.pixelRectToPage(VIEWPORT, { x: 30, y: 30, width: 30, height: 60 })).toEqual({
      x: 110,
      y: 60,
      width: 10,
      height: 20,
    });
  });

  it('clears the whole bitmap in pixel space', () => {
    const canvas = new RecordingCanvas();
    const surface = new CanvasSurface(canvas);
    surface.resize({ cssWidth: 400, cssHeight: 300, pixelWidth: 600, pixelHeight: 450 });
    surface.applyViewportTransform(VIEWPORT);
    canvas.takeOperations();
    surface.clear();
    expect(canvas.operations).toEqual([
      {
        type: 'clearRect',
        rect: { x: 0, y: 0, width: 600, height: 450 },
        transform: [1, 0, 0, 1, 0, 0],
        clip: null,
        globalAlpha: 1,
      },
    ]);
  });

  it('gives the bitmap up on release and takes it back on resize', () => {
    const canvas = new RecordingCanvas();
    const surface = new CanvasSurface(canvas);
    const size = { cssWidth: 400, cssHeight: 300, pixelWidth: 600, pixelHeight: 450 };
    surface.resize(size);
    surface.release();
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
    expect(surface.size.pixelWidth).toBe(0);
    expect(surface.resize(size)).toBe(true);
    expect([canvas.width, canvas.height]).toEqual([600, 450]);
  });

  it('zeroes the canvas on destroy and stays that way', () => {
    const canvas = new RecordingCanvas();
    const surface = new CanvasSurface(canvas);
    surface.resize({ cssWidth: 400, cssHeight: 300, pixelWidth: 600, pixelHeight: 450 });
    surface.destroy();
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
    expect(
      surface.resize({ cssWidth: 400, cssHeight: 300, pixelWidth: 600, pixelHeight: 450 }),
    ).toBe(false);
    expect([canvas.width, canvas.height]).toEqual([0, 0]);
    surface.destroy();
  });
});
