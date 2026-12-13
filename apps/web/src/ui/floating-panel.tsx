import { useEffect, useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { classNames } from './class-names';
import { focusInitialElement } from './focus';
import { Layer, closestLayerElement } from './layer';
import type { PlacementAlignment, PlacementSide } from './placement';
import { anchorElement, useFloatingPosition } from './use-floating-position';
import type { FloatingAnchor } from './use-floating-position';
import './floating-panel.css';

export interface FloatingPanelProps {
  readonly anchor: FloatingAnchor;
  /** Asked to close: Escape, or a press outside the panel and its anchor. */
  readonly onClose: () => void;
  readonly role: 'dialog' | 'menu';
  /** The accessible name. */
  readonly label: string;
  readonly id?: string | undefined;
  readonly side?: PlacementSide | undefined;
  readonly alignment?: PlacementAlignment | undefined;
  readonly offsetPx?: number | undefined;
  readonly className?: string | undefined;
  /** Where focus goes on opening. Default: `data-autofocus`, the first tabbable, or the panel. */
  readonly focusOnOpen?: ((panel: HTMLElement) => void) | undefined;
  /** Keys other than Escape, pressed inside the panel itself (not in an overlay opened from it). */
  readonly onKeyDown?: ((event: KeyboardEvent<HTMLDivElement>) => void) | undefined;
  readonly children: ReactNode;
}

/**
 * The behaviour popovers and menus share. Mounted only while open, it
 *
 * - renders in a layer and keeps itself beside the anchor;
 * - moves focus in when it opens, and back to where it came from when it closes — unless it
 *   closes because of a press elsewhere, where focus follows the press;
 * - asks to close on Escape and on a pointer press outside itself, its anchor and anything opened
 *   from it. The press is not swallowed: a pen that touches the page while a popover is open
 *   closes the popover and starts its stroke.
 */
export function FloatingPanel({
  anchor,
  onClose,
  role,
  label,
  id,
  side,
  alignment,
  offsetPx,
  className,
  focusOnOpen,
  onKeyDown,
  children,
}: FloatingPanelProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const latest = useRef({ anchor, onClose, focusOnOpen });
  const shouldReturnFocus = useRef(true);
  useFloatingPosition(panelRef, anchor, { side, alignment, offsetPx });

  useLayoutEffect(() => {
    latest.current = { anchor, onClose, focusOnOpen };
  });

  // Focus in on mount, back out on unmount. A layout effect, because its cleanup has to run
  // while the panel is still in the document to see whether focus is inside it.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (panel === null) {
      return;
    }
    const ownerDocument = panel.ownerDocument;
    const previouslyFocused = ownerDocument.activeElement;
    const returnTarget =
      previouslyFocused instanceof HTMLElement && previouslyFocused !== ownerDocument.body
        ? previouslyFocused
        : anchorElement(latest.current.anchor);
    shouldReturnFocus.current = true;
    (latest.current.focusOnOpen ?? focusInitialElement)(panel);
    return () => {
      const active = ownerDocument.activeElement;
      const layer = closestLayerElement(panel);
      const isFocusOurs =
        active === null || active === ownerDocument.body || (layer?.contains(active) ?? false);
      if (shouldReturnFocus.current && isFocusOurs && returnTarget instanceof HTMLElement) {
        returnTarget.focus({ preventScroll: true });
      }
    };
  }, []);

  useEffect(() => {
    const panel = panelRef.current;
    if (panel === null) {
      return;
    }
    const ownerDocument = panel.ownerDocument;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) {
        return;
      }
      const layer = closestLayerElement(panel);
      const anchoredTo = anchorElement(latest.current.anchor);
      // The anchor is excluded because it usually toggles the panel itself.
      if ((layer?.contains(target) ?? false) || (anchoredTo?.contains(target) ?? false)) {
        return;
      }
      shouldReturnFocus.current = false;
      latest.current.onClose();
    };
    // Capture phase: a surface that stops propagation (the ink canvas) must not keep us open.
    ownerDocument.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      ownerDocument.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, []);

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // React events bubble through portals, so keys pressed in an overlay opened from this panel
    // arrive here too. They are that overlay's business, not ours.
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) {
      return;
    }
    if (event.key === 'Escape') {
      // For the same reason, stop here: an enclosing overlay must not close along with us.
      event.stopPropagation();
      event.preventDefault();
      onClose();
      return;
    }
    onKeyDown?.(event);
  };

  return (
    <Layer kind="popover">
      <div
        ref={panelRef}
        id={id}
        role={role}
        aria-label={label}
        tabIndex={-1}
        className={classNames('floating-panel', className)}
        onKeyDown={handleKeyDown}
      >
        {children}
      </div>
    </Layer>
  );
}
