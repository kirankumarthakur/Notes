import { cloneElement, useEffect, useId, useMemo, useRef, useState } from 'react';
import type {
  FocusEvent,
  KeyboardEvent,
  PointerEvent,
  ReactElement,
  ReactNode,
  Ref,
  RefObject,
} from 'react';
import { isFocusVisible } from './focus';
import { Layer } from './layer';
import { mergeRefs } from './merge-refs';
import type { PlacementSide } from './placement';
import { useFloatingPosition } from './use-floating-position';
import './tooltip.css';

/** The props a tooltip's anchor element must accept; every DOM element does. */
export interface TooltipAnchorProps {
  readonly ref?: Ref<HTMLElement> | undefined;
  readonly onPointerEnter?: ((event: PointerEvent<HTMLElement>) => void) | undefined;
  readonly onPointerLeave?: ((event: PointerEvent<HTMLElement>) => void) | undefined;
  readonly onPointerDown?: ((event: PointerEvent<HTMLElement>) => void) | undefined;
  readonly onFocus?: ((event: FocusEvent<HTMLElement>) => void) | undefined;
  readonly onBlur?: ((event: FocusEvent<HTMLElement>) => void) | undefined;
  readonly onKeyDown?: ((event: KeyboardEvent<HTMLElement>) => void) | undefined;
  readonly 'aria-describedby'?: string | undefined;
}

export interface TooltipProps {
  /** A few words. A tooltip is a hint: nothing may be available only here. */
  readonly content: ReactNode;
  /** A shortcut hint as it should read, e.g. "Ctrl+Z" or "⌘Z". */
  readonly shortcut?: string | undefined;
  /** Preferred side of the anchor; flips when there is no room. Default `top`. */
  readonly side?: PlacementSide | undefined;
  /**
   * Set when the content repeats the anchor's accessible name (an icon button's label), so that
   * it is not announced a second time as a description.
   */
  readonly isLabel?: boolean | undefined;
  /** Never show; the anchor renders as if it had no tooltip. */
  readonly isDisabled?: boolean | undefined;
  /** Exactly one element that takes a ref and DOM event handlers — a `button`, typically. */
  readonly children: ReactElement<TooltipAnchorProps>;
}

/** Resting a pointer this long shows the tooltip. */
const SHOW_DELAY_MS = 500;
/** Moving on to another anchor within this time shows its tooltip at once. */
const WARM_WINDOW_MS = 400;

// Shared by all tooltips: scanning along a toolbar should not restart the delay on every button.
let lastHiddenAtMs = Number.NEGATIVE_INFINITY;

/**
 * Shows a short hint beside its child when a mouse or pen rests over it, or when it receives
 * keyboard focus.
 *
 * It never appears for touch, where there is no hover and it would only cover the control being
 * pressed, and it goes away on a press or Escape.
 */
export function Tooltip({
  content,
  shortcut,
  side = 'top',
  isLabel = false,
  isDisabled = false,
  children,
}: TooltipProps) {
  const [isHoverOpen, setIsHoverOpen] = useState(false);
  const [isFocusOpen, setIsFocusOpen] = useState(false);
  const anchorRef = useRef<HTMLElement | null>(null);
  const showTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tooltipId = useId();
  const isOpen = (isHoverOpen || isFocusOpen) && !isDisabled;

  const cancelShow = (): void => {
    if (showTimer.current !== null) {
      clearTimeout(showTimer.current);
      showTimer.current = null;
    }
  };
  const hide = (): void => {
    cancelShow();
    setIsHoverOpen(false);
    setIsFocusOpen(false);
  };

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    return () => {
      lastHiddenAtMs = performance.now();
    };
  }, [isOpen]);
  useEffect(() => cancelShow, []);

  const childProps = children.props;
  const childRef = childProps.ref;
  const ref = useMemo(() => mergeRefs(anchorRef, childRef), [childRef]);

  const anchor = cloneElement(children, {
    ref,
    'aria-describedby':
      isOpen && !isLabel
        ? [childProps['aria-describedby'], tooltipId].filter(Boolean).join(' ')
        : childProps['aria-describedby'],
    onPointerEnter: (event) => {
      childProps.onPointerEnter?.(event);
      if (event.pointerType === 'touch') {
        return;
      }
      cancelShow();
      const isWarm = performance.now() - lastHiddenAtMs < WARM_WINDOW_MS;
      showTimer.current = setTimeout(() => setIsHoverOpen(true), isWarm ? 0 : SHOW_DELAY_MS);
    },
    onPointerLeave: (event) => {
      childProps.onPointerLeave?.(event);
      cancelShow();
      setIsHoverOpen(false);
    },
    onPointerDown: (event) => {
      childProps.onPointerDown?.(event);
      hide();
    },
    onFocus: (event) => {
      childProps.onFocus?.(event);
      // Only keyboard focus: a press also focuses a button, and has just hidden the tooltip.
      if (event.target === event.currentTarget && isFocusVisible(event.currentTarget)) {
        setIsFocusOpen(true);
      }
    },
    onBlur: (event) => {
      childProps.onBlur?.(event);
      setIsFocusOpen(false);
    },
    onKeyDown: (event) => {
      childProps.onKeyDown?.(event);
      if (event.key === 'Escape' && isOpen) {
        hide();
      }
    },
  });

  return (
    <>
      {anchor}
      {isOpen ? (
        <Layer kind="tooltip">
          <TooltipBubble id={tooltipId} anchorRef={anchorRef} side={side} shortcut={shortcut}>
            {content}
          </TooltipBubble>
        </Layer>
      ) : null}
    </>
  );
}

interface TooltipBubbleProps {
  readonly id: string;
  readonly anchorRef: RefObject<HTMLElement | null>;
  readonly side: PlacementSide;
  readonly shortcut: string | undefined;
  readonly children: ReactNode;
}

function TooltipBubble({ id, anchorRef, side, shortcut, children }: TooltipBubbleProps) {
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  useFloatingPosition(bubbleRef, anchorRef, { side, alignment: 'center' });
  return (
    <div ref={bubbleRef} id={id} role="tooltip" className="tooltip">
      <span>{children}</span>
      {shortcut !== undefined ? <span className="tooltip-shortcut">{shortcut}</span> : null}
    </div>
  );
}
