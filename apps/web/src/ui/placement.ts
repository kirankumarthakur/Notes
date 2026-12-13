/**
 * Where to put a floating element (tooltip, popover, menu) next to its anchor so that it stays
 * on screen. Pure geometry in viewport coordinates; `useFloatingPosition` does the measuring.
 */

export type PlacementSide = 'top' | 'right' | 'bottom' | 'left';
export type PlacementAlignment = 'start' | 'center' | 'end';

/** A rectangle in viewport (client) CSS pixels. */
export interface PlacementRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface PlacementSize {
  readonly width: number;
  readonly height: number;
}

export interface PlacementRequest {
  readonly anchorRect: PlacementRect;
  readonly floatingSize: PlacementSize;
  readonly viewportSize: PlacementSize;
  /** The side of the anchor to prefer. */
  readonly side: PlacementSide;
  /** How the floating element lines up with the anchor along the other axis. */
  readonly alignment: PlacementAlignment;
  /** Gap between the anchor and the floating element. */
  readonly offsetPx: number;
  /** Distance to keep from the viewport edges. */
  readonly viewportMarginPx: number;
}

export interface Placement {
  /** Top-left corner of the floating element, in whole viewport pixels. */
  readonly left: number;
  readonly top: number;
  /** The side actually used: the preferred one, or its opposite after a flip. */
  readonly side: PlacementSide;
  /** Room for the floating element on that side; a caller can cap its size and scroll. */
  readonly availableWidthPx: number;
  readonly availableHeightPx: number;
}

const OPPOSITE_SIDE: Readonly<Record<PlacementSide, PlacementSide>> = {
  top: 'bottom',
  bottom: 'top',
  left: 'right',
  right: 'left',
};

function isVerticalSide(side: PlacementSide): boolean {
  return side === 'top' || side === 'bottom';
}

function spaceOnSide(side: PlacementSide, request: PlacementRequest): number {
  const { anchorRect, viewportSize, offsetPx, viewportMarginPx } = request;
  switch (side) {
    case 'top':
      return anchorRect.top - offsetPx - viewportMarginPx;
    case 'bottom':
      return (
        viewportSize.height - (anchorRect.top + anchorRect.height) - offsetPx - viewportMarginPx
      );
    case 'left':
      return anchorRect.left - offsetPx - viewportMarginPx;
    case 'right':
      return (
        viewportSize.width - (anchorRect.left + anchorRect.width) - offsetPx - viewportMarginPx
      );
  }
}

/** Clamps to `[min, max]`; when the range is empty the start wins, so content begins on screen. */
function clampToRange(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(value, Math.max(min, max)));
}

function alignedStart(
  alignment: PlacementAlignment,
  anchorStart: number,
  anchorLength: number,
  floatingLength: number,
): number {
  switch (alignment) {
    case 'start':
      return anchorStart;
    case 'center':
      return anchorStart + (anchorLength - floatingLength) / 2;
    case 'end':
      return anchorStart + anchorLength - floatingLength;
  }
}

/**
 * Places a floating element beside its anchor.
 *
 * - **Flip:** if it does not fit on the preferred side and the opposite side has more room, it
 *   goes to the opposite side.
 * - **Shift:** along the other axis it slides just far enough to stay inside the viewport
 *   margins, even if that breaks the requested alignment.
 * - If it fits on neither side it is clamped into the viewport and may cover the anchor; the
 *   reported available size lets the caller shrink it instead.
 */
export function computePlacement(request: PlacementRequest): Placement {
  const { anchorRect, floatingSize, viewportSize, alignment, offsetPx, viewportMarginPx } = request;

  const preferred = request.side;
  const opposite = OPPOSITE_SIDE[preferred];
  const needed = isVerticalSide(preferred) ? floatingSize.height : floatingSize.width;
  const preferredSpace = spaceOnSide(preferred, request);
  const side =
    preferredSpace >= needed || spaceOnSide(opposite, request) <= preferredSpace
      ? preferred
      : opposite;

  const maxLeft = viewportSize.width - viewportMarginPx - floatingSize.width;
  const maxTop = viewportSize.height - viewportMarginPx - floatingSize.height;
  const viewportWidthPx = Math.max(0, viewportSize.width - 2 * viewportMarginPx);
  const viewportHeightPx = Math.max(0, viewportSize.height - 2 * viewportMarginPx);
  const sideSpacePx = Math.max(0, spaceOnSide(side, request));

  let left: number;
  let top: number;
  if (isVerticalSide(side)) {
    left = alignedStart(alignment, anchorRect.left, anchorRect.width, floatingSize.width);
    top =
      side === 'top'
        ? anchorRect.top - offsetPx - floatingSize.height
        : anchorRect.top + anchorRect.height + offsetPx;
  } else {
    top = alignedStart(alignment, anchorRect.top, anchorRect.height, floatingSize.height);
    left =
      side === 'left'
        ? anchorRect.left - offsetPx - floatingSize.width
        : anchorRect.left + anchorRect.width + offsetPx;
  }

  return {
    left: Math.round(clampToRange(left, viewportMarginPx, maxLeft)),
    top: Math.round(clampToRange(top, viewportMarginPx, maxTop)),
    side,
    availableWidthPx: isVerticalSide(side) ? viewportWidthPx : sideSpacePx,
    availableHeightPx: isVerticalSide(side) ? sideSpacePx : viewportHeightPx,
  };
}
