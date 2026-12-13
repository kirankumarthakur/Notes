import type { Point } from '@inkleaf/core';
import type { Viewport } from '../viewport';
import { clampZoom, panViewport, surfaceToPage, zoomViewportAt } from '../viewport';

/** One touch taking part in a navigation gesture. */
export interface GesturePointer {
  readonly pointerId: number;
  /** Surface pixels. */
  readonly surfacePoint: Point;
}

/**
 * Fingers closer together than this (mean distance from their centroid, in surface pixels) do
 * not zoom: the ratio of two tiny spans is mostly digitiser noise.
 */
const MIN_PINCH_SPAN_PX = 8;

function centroidOf(points: readonly Point[]): Point {
  let sumX = 0;
  let sumY = 0;
  for (const point of points) {
    sumX += point.x;
    sumY += point.y;
  }
  const count = Math.max(1, points.length);
  return { x: sumX / count, y: sumY / count };
}

function spanOf(points: readonly Point[], centroid: Point): number {
  let total = 0;
  for (const point of points) {
    total += Math.hypot(point.x - centroid.x, point.y - centroid.y);
  }
  return total / Math.max(1, points.length);
}

/**
 * Turns the touches the arbiter routed to navigation into viewports: one finger pans, two or
 * more pan and pinch around their centroid.
 *
 * The viewport is always derived from where the fingers were when the set of fingers last
 * changed, never accumulated move by move, so a gesture neither drifts nor jumps when a finger
 * is added or lifted. The viewport the gesture began with is kept so that a cancelled gesture
 * — a pen arrived, a touch turned out to be a palm — can be undone exactly.
 */
export class GestureRecognizer {
  private startViewport: Viewport | null = null;
  private baseViewport: Viewport | null = null;
  private currentViewport: Viewport | null = null;
  private readonly basePoints = new Map<number, Point>();
  private readonly currentPoints = new Map<number, Point>();

  /** True between {@link begin} and {@link end} or {@link cancel}. */
  get isActive(): boolean {
    return this.startViewport !== null;
  }

  /**
   * Starts a gesture from `viewport` with the given touches. Beginning while a gesture is
   * active replaces it; the earlier gesture's changes stand.
   */
  begin(viewport: Viewport, pointers: readonly GesturePointer[]): void {
    this.startViewport = viewport;
    this.currentViewport = viewport;
    this.rebase(pointers);
  }

  /**
   * Replaces the set of touches — a second finger joined, or one lifted — keeping the viewport
   * exactly where it is.
   */
  changePointers(pointers: readonly GesturePointer[]): void {
    if (this.startViewport === null) {
      return;
    }
    this.rebase(pointers);
  }

  /**
   * Moves one touch and returns the resulting viewport. A pointer that is not part of the
   * gesture changes nothing.
   *
   * @throws RangeError if no gesture is active.
   */
  movePointer(pointerId: number, surfacePoint: Point): Viewport {
    const baseViewport = this.baseViewport;
    if (baseViewport === null || this.currentViewport === null) {
      throw new RangeError('No gesture is active');
    }
    if (!this.currentPoints.has(pointerId)) {
      return this.currentViewport;
    }
    this.currentPoints.set(pointerId, surfacePoint);

    const basePoints = [...this.basePoints.values()];
    const currentPoints = [...this.currentPoints.values()];
    const baseCentroid = centroidOf(basePoints);
    const currentCentroid = centroidOf(currentPoints);

    let zoom = baseViewport.zoom;
    if (basePoints.length >= 2) {
      const baseSpan = Math.max(MIN_PINCH_SPAN_PX, spanOf(basePoints, baseCentroid));
      const currentSpan = Math.max(MIN_PINCH_SPAN_PX, spanOf(currentPoints, currentCentroid));
      zoom = clampZoom(baseViewport.zoom * (currentSpan / baseSpan));
    }
    // The page point that was under the fingers' centroid stays under it.
    const anchorOnPage = surfaceToPage(baseViewport, baseCentroid);
    this.currentViewport = {
      ...baseViewport,
      zoom,
      pageOriginX: anchorOnPage.x - currentCentroid.x / zoom,
      pageOriginY: anchorOnPage.y - currentCentroid.y / zoom,
    };
    return this.currentViewport;
  }

  /**
   * Finishes the gesture and returns the viewport it arrived at.
   *
   * @throws RangeError if no gesture is active.
   */
  end(): Viewport {
    const viewport = this.currentViewport;
    if (viewport === null) {
      throw new RangeError('No gesture is active');
    }
    this.clear();
    return viewport;
  }

  /**
   * Abandons the gesture and returns the viewport it began with, for the caller to restore.
   *
   * @throws RangeError if no gesture is active.
   */
  cancel(): Viewport {
    const viewport = this.startViewport;
    if (viewport === null) {
      throw new RangeError('No gesture is active');
    }
    this.clear();
    return viewport;
  }

  private rebase(pointers: readonly GesturePointer[]): void {
    this.baseViewport = this.currentViewport;
    this.basePoints.clear();
    this.currentPoints.clear();
    for (const pointer of pointers) {
      this.basePoints.set(pointer.pointerId, pointer.surfacePoint);
      this.currentPoints.set(pointer.pointerId, pointer.surfacePoint);
    }
  }

  private clear(): void {
    this.startViewport = null;
    this.baseViewport = null;
    this.currentViewport = null;
    this.basePoints.clear();
    this.currentPoints.clear();
  }
}

/**
 * The part of a `WheelEvent` the engine reads, as a plain structural type. Browsers report a
 * trackpad pinch as a wheel event with `ctrlKey` set.
 */
export interface WheelData {
  readonly deltaX: number;
  readonly deltaY: number;
  /** `0` pixels, `1` lines, `2` pages, as `WheelEvent.deltaMode`. */
  readonly deltaMode: number;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
}

/** Pixels scrolled per line for wheels that report lines. */
const WHEEL_LINE_HEIGHT_PX = 16;
/** Natural-log zoom change per wheel pixel: a trackpad pinch reports a few pixels per event. */
const ZOOM_PER_WHEEL_PIXEL = 0.01;
/**
 * Largest natural-log zoom change one event may cause. A mouse wheel reports about a hundred
 * pixels per notch; uncapped, one notch would nearly triple the zoom.
 */
const MAX_ZOOM_STEP = 0.25;

/** True when the wheel event zooms (ctrl or ⌘ held, or a trackpad pinch) rather than scrolls. */
export function isZoomWheel(wheel: WheelData): boolean {
  return wheel.ctrlKey || wheel.metaKey;
}

function wheelDeltaPx(delta: number, deltaMode: number, pageLengthPx: number): number {
  if (!Number.isFinite(delta)) {
    return 0;
  }
  if (deltaMode === 1) {
    return delta * WHEEL_LINE_HEIGHT_PX;
  }
  if (deltaMode === 2) {
    return delta * pageLengthPx;
  }
  return delta;
}

/**
 * The viewport after a wheel event: a plain wheel scrolls (shift turns a vertical wheel
 * sideways); ctrl or ⌘ + wheel, and a trackpad pinch, zoom about `surfaceAnchor`, the pointer's
 * position on the surface.
 */
export function applyWheel(viewport: Viewport, wheel: WheelData, surfaceAnchor: Point): Viewport {
  const deltaX = wheelDeltaPx(wheel.deltaX, wheel.deltaMode, viewport.surfaceWidth);
  const deltaY = wheelDeltaPx(wheel.deltaY, wheel.deltaMode, viewport.surfaceHeight);
  if (isZoomWheel(wheel)) {
    const step = Math.min(MAX_ZOOM_STEP, Math.max(-MAX_ZOOM_STEP, -deltaY * ZOOM_PER_WHEEL_PIXEL));
    return zoomViewportAt(viewport, viewport.zoom * Math.exp(step), surfaceAnchor);
  }
  // Not every platform converts shift + wheel to a horizontal delta itself.
  if (wheel.shiftKey && deltaX === 0) {
    return panViewport(viewport, -deltaY, 0);
  }
  return panViewport(viewport, -deltaX, -deltaY);
}
