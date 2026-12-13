import type { KeyboardEvent, ReactNode } from 'react';
import { classNames } from './class-names';
import { FloatingPanel } from './floating-panel';
import { loopTabKey } from './focus';
import type { PlacementAlignment, PlacementSide } from './placement';
import type { FloatingAnchor } from './use-floating-position';
import './popover.css';

export interface PopoverProps {
  readonly isOpen: boolean;
  /** Asked to close: Escape, or a press outside the popover and its anchor. */
  readonly onClose: () => void;
  /** The element (by ref) or viewport rectangle the popover is attached to. */
  readonly anchor: FloatingAnchor;
  /** The accessible name, e.g. "Pen options". */
  readonly label: string;
  readonly id?: string | undefined;
  /** Preferred side of the anchor; flips when there is no room. Default `bottom`. */
  readonly side?: PlacementSide | undefined;
  /** Default `start`. */
  readonly alignment?: PlacementAlignment | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

/**
 * A small non-modal panel anchored to an element: tool options, a colour picker, a notice.
 *
 * It is controlled — pair it with `usePopoverTrigger` for the common button case. Opening moves
 * focus to the element marked `data-autofocus`, or the first control; Tab cycles inside; Escape
 * or a press elsewhere closes it, and focus returns to where it was.
 */
export function Popover({
  isOpen,
  onClose,
  anchor,
  label,
  id,
  side,
  alignment,
  className,
  children,
}: PopoverProps) {
  if (!isOpen) {
    return null;
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // Portalled after everything else, the popover has nothing useful after it in tab order.
    loopTabKey(event, event.currentTarget);
  };
  return (
    <FloatingPanel
      role="dialog"
      anchor={anchor}
      onClose={onClose}
      label={label}
      id={id}
      side={side}
      alignment={alignment}
      className={classNames('popover', className)}
      onKeyDown={handleKeyDown}
    >
      {children}
    </FloatingPanel>
  );
}
