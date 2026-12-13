import type { Affine, Rect } from '@inkleaf/core';
import { rectBottom, rectRight } from '@inkleaf/core';
import type { Viewport } from '../viewport';
import type { DrawingContext, SurfaceCanvas } from './drawing-context';

/**
 * The most pixels all of the engine's canvases may hold together (ink engine design §6).
 * A canvas pixel costs four bytes, so this is about 96 MB of bitmaps.
 */
export const INK_MEMORY_BUDGET_PIXELS = 24_000_000;

/** The size of the page surface as measured: in CSS pixels and in physical device pixels. */
export interface SurfaceSize {
  readonly cssWidth: number;
  readonly cssHeight: number;
  /** Whole device pixels the surface covers. */
  readonly deviceWidth: number;
  readonly deviceHeight: number;
}

/** The size a canvas is given: how large it is laid out, and how many pixels its bitmap has. */
export interface CanvasSize {
  readonly cssWidth: number;
  readonly cssHeight: number;
  /** Whole pixels of the bitmap. */
  readonly pixelWidth: number;
  readonly pixelHeight: number;
}

const EMPTY_CANVAS_SIZE: CanvasSize = { cssWidth: 0, cssHeight: 0, pixelWidth: 0, pixelHeight: 0 };

function wholePixels(value: number): number {
  return Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
}

/**
 * The device-pixel size of a surface when the browser does not report it: `round(css × dpr)`.
 * Exact for integer ratios; at fractional display scaling it can be a pixel off, which is why
 * the observed `device-pixel-content-box` is preferred where it exists.
 */
export function surfaceSizeFromCss(
  cssWidth: number,
  cssHeight: number,
  devicePixelRatio: number,
): SurfaceSize {
  const ratio = Number.isFinite(devicePixelRatio) && devicePixelRatio > 0 ? devicePixelRatio : 1;
  const width = Number.isFinite(cssWidth) && cssWidth > 0 ? cssWidth : 0;
  const height = Number.isFinite(cssHeight) && cssHeight > 0 ? cssHeight : 0;
  return {
    cssWidth: width,
    cssHeight: height,
    deviceWidth: wholePixels(width * ratio),
    deviceHeight: wholePixels(height * ratio),
  };
}

/**
 * The factor, at most 1, by which each side of every canvas must shrink for `canvasCount`
 * canvases of `deviceWidth × deviceHeight` to fit in `budgetPixels` together.
 *
 * @throws RangeError if the canvas count or the budget is not positive.
 */
export function resolutionScaleForBudget(
  deviceWidth: number,
  deviceHeight: number,
  canvasCount: number,
  budgetPixels: number = INK_MEMORY_BUDGET_PIXELS,
): number {
  if (!Number.isInteger(canvasCount) || canvasCount < 1) {
    throw new RangeError('The memory budget is shared by at least one canvas');
  }
  if (!Number.isFinite(budgetPixels) || budgetPixels <= 0) {
    throw new RangeError('The memory budget must be a positive number of pixels');
  }
  const wantedPixels = deviceWidth * deviceHeight * canvasCount;
  if (!(wantedPixels > budgetPixels)) {
    return 1;
  }
  return Math.sqrt(budgetPixels / wantedPixels);
}

/**
 * The size to give each of `canvasCount` canvases stacked over a surface. Normally the bitmap
 * matches the surface's device pixels exactly, which is what makes ink sharp at any display
 * scaling. When that would exceed the memory budget the bitmaps shrink just enough to fit and
 * the browser stretches them: softer ink, but no lost canvas.
 */
export function planCanvasSize(
  surface: SurfaceSize,
  canvasCount: number,
  budgetPixels: number = INK_MEMORY_BUDGET_PIXELS,
): CanvasSize {
  const deviceWidth = wholePixels(surface.deviceWidth);
  const deviceHeight = wholePixels(surface.deviceHeight);
  const scale = resolutionScaleForBudget(deviceWidth, deviceHeight, canvasCount, budgetPixels);
  if (deviceWidth === 0 || deviceHeight === 0) {
    return { ...EMPTY_CANVAS_SIZE, cssWidth: surface.cssWidth, cssHeight: surface.cssHeight };
  }
  return {
    cssWidth: surface.cssWidth,
    cssHeight: surface.cssHeight,
    // Rounding down keeps the product within the budget.
    pixelWidth: scale === 1 ? deviceWidth : Math.max(1, Math.floor(deviceWidth * scale)),
    pixelHeight: scale === 1 ? deviceHeight : Math.max(1, Math.floor(deviceHeight * scale)),
  };
}

/**
 * One canvas of the page surface: its bitmap size, the mapping between page units and its
 * pixels, and the drawing context. Renderers paint through it; the controller sizes it.
 *
 * The context scale is derived from the bitmap's actual size, per axis, never from
 * `devicePixelRatio`: the two differ at fractional display scaling and when the memory budget
 * has reduced the resolution.
 */
export class CanvasSurface {
  /** The context to paint with. Its state is reset whenever the bitmap is reallocated. */
  readonly context: DrawingContext;
  private currentSize: CanvasSize = EMPTY_CANVAS_SIZE;
  private generation = 0;
  private isDestroyed = false;

  /**
   * @param contextSettings - passed to `getContext('2d', …)`, e.g. `{ desynchronized: true }`
   * for the wet-ink canvas.
   * @throws TypeError if the canvas has no 2D context to give.
   */
  constructor(
    readonly canvas: SurfaceCanvas,
    contextSettings?: CanvasRenderingContext2DSettings,
  ) {
    const context = canvas.getContext('2d', contextSettings);
    if (context === null) {
      throw new TypeError('The canvas has no 2D context');
    }
    this.context = context;
  }

  get size(): CanvasSize {
    return this.currentSize;
  }

  /**
   * Counts the times the bitmap has been wiped by a resize. A painter that remembers the
   * value it painted at knows, when it differs, that nothing of its work is left.
   */
  get bitmapGeneration(): number {
    return this.generation;
  }

  /** Bitmap pixels per CSS pixel, horizontally. 1 while the surface has no width. */
  get pixelsPerCssPixelX(): number {
    const { cssWidth, pixelWidth } = this.currentSize;
    return cssWidth > 0 && pixelWidth > 0 ? pixelWidth / cssWidth : 1;
  }

  /** Bitmap pixels per CSS pixel, vertically. 1 while the surface has no height. */
  get pixelsPerCssPixelY(): number {
    const { cssHeight, pixelHeight } = this.currentSize;
    return cssHeight > 0 && pixelHeight > 0 ? pixelHeight / cssHeight : 1;
  }

  /**
   * Gives the canvas a new size. If anything changed the bitmap is blank afterwards and
   * {@link bitmapGeneration} has moved on; returns whether that happened.
   *
   * @throws RangeError if a pixel size is not a whole, non-negative number.
   */
  resize(size: CanvasSize): boolean {
    if (this.isDestroyed) {
      return false;
    }
    for (const pixels of [size.pixelWidth, size.pixelHeight]) {
      if (!Number.isInteger(pixels) || pixels < 0) {
        throw new RangeError('A canvas bitmap has a whole number of pixels');
      }
    }
    const previous = this.currentSize;
    if (
      previous.pixelWidth === size.pixelWidth &&
      previous.pixelHeight === size.pixelHeight &&
      previous.cssWidth === size.cssWidth &&
      previous.cssHeight === size.cssHeight
    ) {
      return false;
    }
    this.currentSize = { ...size };
    if (this.canvas.width !== size.pixelWidth || this.canvas.height !== size.pixelHeight) {
      // Assigning either dimension reallocates the bitmap and resets the context.
      this.canvas.width = size.pixelWidth;
      this.canvas.height = size.pixelHeight;
    } else {
      // Same bitmap, different scale: what is on it is at the wrong scale now.
      this.clear();
    }
    this.generation += 1;
    return true;
  }

  /** The transform from page units to bitmap pixels for a viewport. */
  viewportTransform(viewport: Viewport): Affine {
    const scaleX = viewport.zoom * this.pixelsPerCssPixelX;
    const scaleY = viewport.zoom * this.pixelsPerCssPixelY;
    // Subtracting from zero rather than negating keeps an origin of 0 from becoming -0.
    return [
      scaleX,
      0,
      0,
      scaleY,
      (0 - viewport.pageOriginX) * scaleX,
      (0 - viewport.pageOriginY) * scaleY,
    ];
  }

  /** Sets the context's transform so that drawing is in page units under `viewport`. */
  applyViewportTransform(viewport: Viewport): void {
    const [a, b, c, d, e, f] = this.viewportTransform(viewport);
    this.context.setTransform(a, b, c, d, e, f);
  }

  /** Sets the context's transform so that drawing is in bitmap pixels. */
  applyPixelTransform(): void {
    this.context.setTransform(1, 0, 0, 1, 0, 0);
  }

  /** Sets the context's transform so that drawing is in CSS pixels of the surface. */
  applySurfaceTransform(): void {
    this.context.setTransform(this.pixelsPerCssPixelX, 0, 0, this.pixelsPerCssPixelY, 0, 0);
  }

  /**
   * The whole bitmap pixels a page rectangle touches under `viewport`: snapped outward, grown
   * by `paddingPixels` on every side and clipped to the bitmap. `null` when none of it is on
   * the bitmap.
   */
  pageRectToPixels(viewport: Viewport, rect: Rect, paddingPixels = 0): Rect | null {
    const [scaleX, , , scaleY, offsetX, offsetY] = this.viewportTransform(viewport);
    const { pixelWidth, pixelHeight } = this.currentSize;
    const left = Math.max(0, Math.floor(rect.x * scaleX + offsetX) - paddingPixels);
    const top = Math.max(0, Math.floor(rect.y * scaleY + offsetY) - paddingPixels);
    const right = Math.min(
      pixelWidth,
      Math.ceil(rectRight(rect) * scaleX + offsetX) + paddingPixels,
    );
    const bottom = Math.min(
      pixelHeight,
      Math.ceil(rectBottom(rect) * scaleY + offsetY) + paddingPixels,
    );
    if (!(right > left) || !(bottom > top)) {
      return null;
    }
    return { x: left, y: top, width: right - left, height: bottom - top };
  }

  /** The page rectangle a rectangle of bitmap pixels shows under `viewport`. */
  pixelRectToPage(viewport: Viewport, pixelRect: Rect): Rect {
    const [scaleX, , , scaleY, offsetX, offsetY] = this.viewportTransform(viewport);
    return {
      x: (pixelRect.x - offsetX) / scaleX,
      y: (pixelRect.y - offsetY) / scaleY,
      width: pixelRect.width / scaleX,
      height: pixelRect.height / scaleY,
    };
  }

  /** Makes the whole bitmap transparent. The context's transform is left in bitmap pixels. */
  clear(): void {
    this.applyPixelTransform();
    this.context.clearRect(0, 0, this.currentSize.pixelWidth, this.currentSize.pixelHeight);
  }

  /**
   * Frees the bitmap without giving up the surface: the canvas shrinks to nothing until the
   * next {@link resize}. For buffers that are only needed now and then.
   */
  release(): void {
    this.resize({ ...this.currentSize, pixelWidth: 0, pixelHeight: 0 });
  }

  /** Frees the bitmap for good. Browsers keep canvas memory until the size is zeroed. */
  destroy(): void {
    if (this.isDestroyed) {
      return;
    }
    this.release();
    this.isDestroyed = true;
  }
}
