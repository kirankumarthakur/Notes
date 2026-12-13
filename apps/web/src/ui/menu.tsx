import { Check } from 'lucide-react';
import { createContext, useContext, useId, useRef } from 'react';
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react';
import { classNames } from './class-names';
import { FloatingPanel } from './floating-panel';
import { Icon } from './icon';
import type { IconGlyph } from './icon';
import type { PlacementAlignment, PlacementSide } from './placement';
import type { FloatingAnchor } from './use-floating-position';
import './menu.css';

/** Where focus starts when a menu opens. */
export type MenuInitialFocus = 'first' | 'last' | 'menu';

export interface MenuProps {
  readonly isOpen: boolean;
  /** Asked to close: an item was chosen, Escape or Tab, or a press outside. */
  readonly onClose: () => void;
  /** The element (by ref) or viewport rectangle the menu is attached to. */
  readonly anchor: FloatingAnchor;
  /** The accessible name, e.g. "Page actions". */
  readonly label: string;
  readonly id?: string | undefined;
  /** Preferred side of the anchor; flips when there is no room. Default `bottom`. */
  readonly side?: PlacementSide | undefined;
  /** Default `start`. */
  readonly alignment?: PlacementAlignment | undefined;
  /**
   * `first` (default) and `last` suit a menu opened from the keyboard; `menu` focuses the menu
   * itself so that no item looks chosen after a pointer opened it.
   */
  readonly initialFocus?: MenuInitialFocus | undefined;
  readonly className?: string | undefined;
  /** `MenuItem`, `MenuSeparator` and `MenuGroup` elements. */
  readonly children: ReactNode;
}

const MenuCloseContext = createContext<(() => void) | null>(null);

const ITEM_SELECTOR = '.menu-item:not(:disabled)';
/** A pause longer than this starts a new type-ahead search. */
const TYPE_AHEAD_RESET_MS = 600;

function menuItems(menu: HTMLElement): HTMLElement[] {
  return [...menu.querySelectorAll<HTMLElement>(ITEM_SELECTOR)];
}

/**
 * A menu of commands anchored to an element or a point.
 *
 * It is controlled — pair it with `useMenuTrigger` for the common button case. Arrow keys, Home
 * and End move between items, typing jumps to an item by its first letters, Enter or Space
 * chooses, Escape or Tab closes; focus then returns to where it was.
 */
export function Menu({
  isOpen,
  onClose,
  anchor,
  label,
  id,
  side,
  alignment,
  initialFocus = 'first',
  className,
  children,
}: MenuProps) {
  const typeAhead = useRef({ text: '', lastKeyAtMs: 0 });
  if (!isOpen) {
    return null;
  }

  const focusOnOpen = (menu: HTMLElement): void => {
    const items = menuItems(menu);
    const target =
      initialFocus === 'first' ? items[0] : initialFocus === 'last' ? items.at(-1) : menu;
    (target ?? menu).focus({ preventScroll: true });
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const menu = event.currentTarget;
    const items = menuItems(menu);
    const activeIndex = items.findIndex((item) => item === menu.ownerDocument.activeElement);
    const focusItem = (index: number): void => {
      event.preventDefault();
      items.at(index % Math.max(items.length, 1))?.focus();
    };
    switch (event.key) {
      case 'ArrowDown':
        focusItem(activeIndex + 1);
        return;
      case 'ArrowUp':
        focusItem(activeIndex <= 0 ? -1 : activeIndex - 1);
        return;
      case 'Home':
      case 'PageUp':
        focusItem(0);
        return;
      case 'End':
      case 'PageDown':
        focusItem(-1);
        return;
      case 'Tab':
        // The menu is portalled, so Tab has nowhere sensible to go from here: close instead,
        // which puts focus back on the trigger.
        event.preventDefault();
        onClose();
        return;
    }
    if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey) {
      return;
    }
    const search = typeAhead.current;
    const isContinuing = event.timeStamp - search.lastKeyAtMs < TYPE_AHEAD_RESET_MS;
    if (event.key === ' ' && !(isContinuing && search.text !== '')) {
      return; // Space chooses the focused item unless it is part of a word being typed.
    }
    event.preventDefault();
    search.text = (isContinuing ? search.text : '') + event.key.toLocaleLowerCase();
    search.lastKeyAtMs = event.timeStamp;
    // A single letter cycles through the items that start with it; more letters refine.
    const startIndex = search.text.length === 1 ? activeIndex + 1 : Math.max(activeIndex, 0);
    const ordered = [...items.slice(startIndex), ...items.slice(0, startIndex)];
    ordered
      .find((item) => (item.textContent ?? '').trim().toLocaleLowerCase().startsWith(search.text))
      ?.focus();
  };

  return (
    <FloatingPanel
      role="menu"
      anchor={anchor}
      onClose={onClose}
      label={label}
      id={id}
      side={side}
      alignment={alignment}
      className={classNames('menu', className)}
      focusOnOpen={focusOnOpen}
      onKeyDown={handleKeyDown}
    >
      <MenuCloseContext value={onClose}>{children}</MenuCloseContext>
    </FloatingPanel>
  );
}

export interface MenuItemProps {
  /** Runs when the item is chosen; the menu then closes unless `keepsMenuOpen` is set. */
  readonly onSelect?: (() => void) | undefined;
  /** Ignored on a checkable item, whose leading slot shows the check mark. */
  readonly icon?: IconGlyph | undefined;
  /** A shortcut hint as it should read, e.g. "Ctrl+D" or "⌘D". Display only. */
  readonly shortcut?: string | undefined;
  /** Makes the item checkable and sets its state. Leave undefined for a plain command. */
  readonly isChecked?: boolean | undefined;
  /** How a checkable item behaves: on/off (`checkbox`, default) or one of a group (`radio`). */
  readonly checkType?: 'checkbox' | 'radio' | undefined;
  /** For destructive commands. */
  readonly tone?: 'default' | 'danger' | undefined;
  readonly isDisabled?: boolean | undefined;
  /** Keep the menu open after choosing — for toggles a user may flip several of. */
  readonly keepsMenuOpen?: boolean | undefined;
  readonly children: ReactNode;
}

/** One command in a `Menu`. */
export function MenuItem({
  onSelect,
  icon,
  shortcut,
  isChecked,
  checkType = 'checkbox',
  tone = 'default',
  isDisabled = false,
  keepsMenuOpen = false,
  children,
}: MenuItemProps) {
  const closeMenu = useContext(MenuCloseContext);
  const isCheckable = isChecked !== undefined;
  const role = !isCheckable
    ? 'menuitem'
    : checkType === 'radio'
      ? 'menuitemradio'
      : 'menuitemcheckbox';

  const handleClick = (): void => {
    onSelect?.();
    if (!keepsMenuOpen) {
      closeMenu?.();
    }
  };
  // The highlight follows a mouse or a hovering pen, as in a native menu. A finger has no hover,
  // and focusing on touch would scroll-fight; its press activates the item directly.
  const handlePointerMove = (event: PointerEvent<HTMLButtonElement>): void => {
    if (event.pointerType !== 'touch' && event.currentTarget !== document.activeElement) {
      event.currentTarget.focus({ preventScroll: true });
    }
  };

  return (
    <button
      type="button"
      role={role}
      aria-checked={isCheckable ? isChecked : undefined}
      tabIndex={-1}
      disabled={isDisabled}
      className={classNames('menu-item', tone === 'danger' && 'menu-item-danger')}
      onClick={handleClick}
      onPointerMove={handlePointerMove}
    >
      {isCheckable ? (
        <span className="menu-item-indicator">{isChecked ? <Icon icon={Check} /> : null}</span>
      ) : icon !== undefined ? (
        <span className="menu-item-indicator">
          <Icon icon={icon} />
        </span>
      ) : null}
      <span className="menu-item-label">{children}</span>
      {shortcut !== undefined ? <span className="menu-item-shortcut">{shortcut}</span> : null}
    </button>
  );
}

/** A hairline between groups of items. */
export function MenuSeparator() {
  return <div role="separator" className="menu-separator" />;
}

export interface MenuGroupProps {
  /** Shown above the group and announced as its name. */
  readonly label: string;
  readonly children: ReactNode;
}

/** Items that belong together under a small heading — a set of radio items, typically. */
export function MenuGroup({ label, children }: MenuGroupProps) {
  const labelId = useId();
  return (
    <div role="group" aria-labelledby={labelId}>
      <div id={labelId} className="menu-group-label">
        {label}
      </div>
      {children}
    </div>
  );
}
