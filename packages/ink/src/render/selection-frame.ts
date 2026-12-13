import type { Affine, Point, Rect } from '@inkleaf/core';
import { applyAffine, distanceBetween, rectBottom, rectRight } from '@inkleaf/core';
import { isPointInPolygon } from '../geometry/intersection';
import type { Viewport } from '../viewport';
import { pageToSurface } from '../viewport';

/** The frame is drawn this far outside the selection's bounds, in surface pixels. */
export const SELECTION_FRAME_PADDING_PX = 6;
/** Radius of a handle as drawn, in surface pixels. */
export const SELECTION_HANDLE_RADIUS_PX = 5;
/** Distance of the rotation handle above the frame's top edge, in surface pixels. */
export const ROTATE_HANDLE_OFFSET_PX = 24;
/** A pointer this close to a handle's centre, in surface pixels, grabs it. */
export const SELECTION_HANDLE_REACH_PX = 14;

/** The frame around a selection: what the overlay draws and what the lasso tool grabs. */
export interface SelectionFrame {
  /** The selection's bounds on the page, as they were when the gesture began. */
  readonly rect: Rect;
  /**
   * The move, scale or rotation being previewed, in page space; `null` for none. The frame is
   * `rect` carried by it, so a rotated selection has a rotated frame.
   */
  readonly transform: Affine | null;
  /** False when the selection can only be moved: no handles are drawn or grabbed. */
  readonly hasHandles: boolean;
}

export type SelectionHandleKind =
  'scale-top-left' | 'scale-top-right' | 'scale-bottom-right' | 'scale-bottom-left' | 'rotate';

export interface SelectionHandle {
  readonly kind: SelectionHandleKind;
  /** The handle's centre in surface pixels. */
  readonly surfacePoint: Point;
}

/** The frame's outline in surface pixels. */
export interface SelectionFrameOutline {
  /** Top-left, top-right, bottom-right, bottom-left — of the selection, wherever it now faces. */
  readonly corners: readonly [Point, Point, Point, Point];
  /** Where the stem of the rotation handle leaves the frame: the middle of its top edge. */
  readonly topCenter: Point;
  /** The centre of the rotation handle. */
  readonly rotateHandle: Point;
}

function unitVector(from: Point, to: Point, fallback: Point): Point {
  const length = distanceBetween(from, to);
  return length > 1e-9 ? { x: (to.x - from.x) / length, y: (to.y - from.y) / length } : fallback;
}

function offsetPoint(
  point: Point,
  first: Point,
  firstBy: number,
  second: Point,
  secondBy: number,
): Point {
  return {
    x: point.x + first.x * firstBy + second.x * secondBy,
    y: point.y + first.y * firstBy + second.y * secondBy,
  };
}

/**
 * Where a selection frame is on the surface: the selection's bounds carried by the preview
 * transform and the viewport, then pushed outward by {@link SELECTION_FRAME_PADDING_PX} so the
 * frame does not sit on the ink.
 */
export function selectionFrameOutline(
  frame: SelectionFrame,
  viewport: Viewport,
): SelectionFrameOutline {
  const { rect, transform } = frame;
  const place = (x: number, y: number): Point => {
    const pagePoint = transform === null ? { x, y } : applyAffine(transform, { x, y });
    return pageToSurface(viewport, pagePoint);
  };
  const topLeft = place(rect.x, rect.y);
  const topRight = place(rectRight(rect), rect.y);
  const bottomRight = place(rectRight(rect), rectBottom(rect));
  const bottomLeft = place(rect.x, rectBottom(rect));

  // The frame's own axes on the surface. A selection of no width or height (a single dot, a
  // horizontal line) still gets a frame, squared off from whichever axis it does have.
  let along = unitVector(topLeft, topRight, { x: 0, y: 0 });
  let down = unitVector(topLeft, bottomLeft, { x: 0, y: 0 });
  if (along.x === 0 && along.y === 0) {
    along = down.x === 0 && down.y === 0 ? { x: 1, y: 0 } : { x: down.y, y: -down.x };
  }
  if (down.x === 0 && down.y === 0) {
    down = { x: -along.y, y: along.x };
  }

  const padding = SELECTION_FRAME_PADDING_PX;
  const corners: [Point, Point, Point, Point] = [
    offsetPoint(topLeft, along, -padding, down, -padding),
    offsetPoint(topRight, along, padding, down, -padding),
    offsetPoint(bottomRight, along, padding, down, padding),
    offsetPoint(bottomLeft, along, -padding, down, padding),
  ];
  const topCenter = {
    x: (corners[0].x + corners[1].x) / 2,
    y: (corners[0].y + corners[1].y) / 2,
  };
  return {
    corners,
    topCenter,
    rotateHandle: offsetPoint(topCenter, down, -ROTATE_HANDLE_OFFSET_PX, along, 0),
  };
}

/** The handles of a frame, corners first and the rotation handle last; none if it has none. */
export function selectionHandles(frame: SelectionFrame, viewport: Viewport): SelectionHandle[] {
  if (!frame.hasHandles) {
    return [];
  }
  const outline = selectionFrameOutline(frame, viewport);
  return [
    { kind: 'scale-top-left', surfacePoint: outline.corners[0] },
    { kind: 'scale-top-right', surfacePoint: outline.corners[1] },
    { kind: 'scale-bottom-right', surfacePoint: outline.corners[2] },
    { kind: 'scale-bottom-left', surfacePoint: outline.corners[3] },
    { kind: 'rotate', surfacePoint: outline.rotateHandle },
  ];
}

/**
 * The handle a pointer at `surfacePoint` grabs: the nearest one within `reachPx` of its
 * centre, or `null`.
 */
export function selectionHandleAt(
  frame: SelectionFrame,
  viewport: Viewport,
  surfacePoint: Point,
  reachPx: number = SELECTION_HANDLE_REACH_PX,
): SelectionHandleKind | null {
  let nearest: SelectionHandleKind | null = null;
  let nearestDistance = reachPx;
  for (const handle of selectionHandles(frame, viewport)) {
    const distance = distanceBetween(handle.surfacePoint, surfacePoint);
    if (distance <= nearestDistance) {
      nearest = handle.kind;
      nearestDistance = distance;
    }
  }
  return nearest;
}

/** True when `surfacePoint` is inside the frame: a drag from there moves the selection. */
export function isPointInSelectionFrame(
  frame: SelectionFrame,
  viewport: Viewport,
  surfacePoint: Point,
): boolean {
  return isPointInPolygon(surfacePoint, selectionFrameOutline(frame, viewport).corners);
}
