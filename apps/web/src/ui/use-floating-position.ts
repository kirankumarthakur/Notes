import { useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import { computePlacement } from './placement';
import type { PlacementAlignment, PlacementRect, PlacementSide } from './placement';

/**
 * What a floating element is attached to: a ref to an element, or a rectangle in viewport
 * coordinates (a context menu at the pointer, a selection on the page).
 */
export type FloatingAnchor = RefObject<Element | null> | PlacementRect;

export interface FloatingPositionOptions {
  readonly side?: PlacementSide | undefined;
  readonly alignment?: PlacementAlignment | undefined;
  /** Gap between anchor and floating element. */
  readonly offsetPx?: number | undefined;
}

const DEFAULT_OFFSET_PX = 6;
const VIEWPORT_MARGIN_PX = 8;
/** Below this a scrolling panel is useless; let it overlap its anchor instead. */
const MIN_AVAILABLE_HEIGHT_PX = 120;

/** The element an anchor refers to, or null for a rectangle anchor. */
export function anchorElement(anchor: FloatingAnchor): Element | null {
  return 'current' in anchor ? anchor.current : null;
}

function anchorRect(anchor: FloatingAnchor): PlacementRect | null {
  if ('current' in anchor) {
    return anchor.current?.getBoundingClientRect() ?? null;
  }
  return anchor;
}

/**
 * Keeps a `position: fixed` element placed beside its anchor for as long as it is mounted:
 * on mount, on every render, and when the window resizes, anything scrolls, or either element
 * changes size. Writes `left`, `top` and `max-height` as inline styles and the side actually
 * used as `data-side`.
 *
 * The element must have `top: 0; left: 0; width: max-content` in CSS, so that its measured size
 * does not depend on where it currently is.
 */
export function useFloatingPosition(
  floatingRef: RefObject<HTMLElement | null>,
  anchor: FloatingAnchor,
  options: FloatingPositionOptions = {},
): void {
  const { side = 'bottom', alignment = 'start', offsetPx = DEFAULT_OFFSET_PX } = options;
  const latest = useRef({ anchor, side, alignment, offsetPx });
  const updateRef = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    latest.current = { anchor, side, alignment, offsetPx };
    updateRef.current?.();
  });

  useLayoutEffect(() => {
    const floating = floatingRef.current;
    if (floating === null) {
      return;
    }
    const update = (): void => {
      const current = latest.current;
      const rect = anchorRect(current.anchor);
      if (rect === null) {
        return;
      }
      const root = floating.ownerDocument.documentElement;
      // offset* and scroll* ignore transforms, so an enter animation does not skew the result;
      // scrollHeight is the natural height even while max-height is capping the element.
      const borderHeight = floating.offsetHeight - floating.clientHeight;
      const placement = computePlacement({
        anchorRect: rect,
        floatingSize: {
          width: floating.offsetWidth,
          height: floating.scrollHeight + borderHeight,
        },
        viewportSize: { width: root.clientWidth, height: root.clientHeight },
        side: current.side,
        alignment: current.alignment,
        offsetPx: current.offsetPx,
        viewportMarginPx: VIEWPORT_MARGIN_PX,
      });
      const maxHeightPx = Math.max(placement.availableHeightPx, MIN_AVAILABLE_HEIGHT_PX);
      floating.style.maxHeight = `${maxHeightPx}px`;
      floating.style.left = `${placement.left}px`;
      floating.style.top = `${placement.top}px`;
      floating.dataset['side'] = placement.side;
    };
    updateRef.current = update;
    update();

    const view = floating.ownerDocument.defaultView;
    const onScroll = (event: Event): void => {
      // The panel's own content scrolling does not move it.
      if (event.target instanceof Node && floating.contains(event.target)) {
        return;
      }
      update();
    };
    view?.addEventListener('resize', update);
    view?.addEventListener('scroll', onScroll, { capture: true, passive: true });
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update);
    observer?.observe(floating);
    const element = anchorElement(latest.current.anchor);
    if (element !== null) {
      observer?.observe(element);
    }
    return () => {
      updateRef.current = null;
      view?.removeEventListener('resize', update);
      view?.removeEventListener('scroll', onScroll, { capture: true });
      observer?.disconnect();
    };
  }, [floatingRef]);
}
