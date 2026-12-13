import { useCallback, useId, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, RefObject } from 'react';
import type { MenuInitialFocus } from './menu';

export interface MenuTrigger<TElement extends HTMLElement> {
  readonly isOpen: boolean;
  readonly open: (initialFocus?: MenuInitialFocus) => void;
  readonly close: () => void;
  /** Spread onto the button that opens the menu. */
  readonly triggerProps: {
    readonly ref: RefObject<TElement | null>;
    readonly 'aria-haspopup': 'menu';
    readonly 'aria-expanded': boolean;
    readonly 'aria-controls': string | undefined;
    readonly onClick: (event: MouseEvent<TElement>) => void;
    readonly onKeyDown: (event: KeyboardEvent<TElement>) => void;
  };
  /** Spread onto the `Menu`. */
  readonly menuProps: {
    readonly id: string;
    readonly isOpen: boolean;
    readonly onClose: () => void;
    readonly anchor: RefObject<TElement | null>;
    readonly initialFocus: MenuInitialFocus;
  };
}

/**
 * The state and wiring for a button that opens a `Menu` anchored to itself:
 *
 * ```tsx
 * const more = useMenuTrigger<HTMLButtonElement>();
 * <IconButton {...more.triggerProps} label="More" icon={Ellipsis} />
 * <Menu {...more.menuProps} label="Page actions">…</Menu>
 * ```
 *
 * A press toggles the menu. From the keyboard, Enter, Space and ArrowDown open it on its first
 * item and ArrowUp on its last; a pointer opens it with no item highlighted.
 */
export function useMenuTrigger<
  TElement extends HTMLElement = HTMLButtonElement,
>(): MenuTrigger<TElement> {
  const [isOpen, setIsOpen] = useState(false);
  const [initialFocus, setInitialFocus] = useState<MenuInitialFocus>('first');
  const triggerRef = useRef<TElement | null>(null);
  const id = useId();

  const open = useCallback((focus: MenuInitialFocus = 'first') => {
    setInitialFocus(focus);
    setIsOpen(true);
  }, []);
  const close = useCallback(() => setIsOpen(false), []);

  return useMemo(
    () => ({
      isOpen,
      open,
      close,
      triggerProps: {
        ref: triggerRef,
        'aria-haspopup': 'menu',
        'aria-expanded': isOpen,
        'aria-controls': isOpen ? id : undefined,
        onClick: (event) => {
          if (isOpen) {
            close();
          } else {
            // A click with no pointer behind it (detail 0) came from Enter or Space.
            open(event.detail === 0 ? 'first' : 'menu');
          }
        },
        onKeyDown: (event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            open(event.key === 'ArrowDown' ? 'first' : 'last');
          }
        },
      },
      menuProps: { id, isOpen, onClose: close, anchor: triggerRef, initialFocus },
    }),
    [isOpen, initialFocus, open, close, id],
  );
}
