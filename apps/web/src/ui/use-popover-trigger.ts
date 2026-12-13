import { useCallback, useId, useMemo, useRef, useState } from 'react';
import type { RefObject } from 'react';

export interface PopoverTrigger<TElement extends HTMLElement> {
  readonly isOpen: boolean;
  readonly open: () => void;
  readonly close: () => void;
  /** Spread onto the button that opens the popover. */
  readonly triggerProps: {
    readonly ref: RefObject<TElement | null>;
    readonly 'aria-haspopup': 'dialog';
    readonly 'aria-expanded': boolean;
    readonly 'aria-controls': string | undefined;
    readonly onClick: () => void;
  };
  /** Spread onto the `Popover`. */
  readonly popoverProps: {
    readonly id: string;
    readonly isOpen: boolean;
    readonly onClose: () => void;
    readonly anchor: RefObject<TElement | null>;
  };
}

/**
 * The state and wiring for a button that toggles a `Popover` anchored to itself:
 *
 * ```tsx
 * const options = usePopoverTrigger<HTMLButtonElement>();
 * <Button {...options.triggerProps}>Options</Button>
 * <Popover {...options.popoverProps} label="Options">…</Popover>
 * ```
 */
export function usePopoverTrigger<
  TElement extends HTMLElement = HTMLButtonElement,
>(): PopoverTrigger<TElement> {
  const [isOpen, setIsOpen] = useState(false);
  const triggerRef = useRef<TElement | null>(null);
  const id = useId();
  const open = useCallback(() => setIsOpen(true), []);
  const close = useCallback(() => setIsOpen(false), []);
  const toggle = useCallback(() => setIsOpen((wasOpen) => !wasOpen), []);

  return useMemo(
    () => ({
      isOpen,
      open,
      close,
      triggerProps: {
        ref: triggerRef,
        'aria-haspopup': 'dialog',
        'aria-expanded': isOpen,
        'aria-controls': isOpen ? id : undefined,
        onClick: toggle,
      },
      popoverProps: { id, isOpen, onClose: close, anchor: triggerRef },
    }),
    [isOpen, open, close, toggle, id],
  );
}
