/** Focus bookkeeping shared by the overlays: what Tab can reach, and keeping it inside. */

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[contenteditable="true"]',
  '[tabindex]',
].join(',');

function isOutOfTabOrder(element: HTMLElement): boolean {
  if (element.tabIndex < 0 || element.closest('[inert]') !== null) {
    return true;
  }
  // Tab stops at one radio button per group: the checked one, or any if none is checked.
  if (element instanceof HTMLInputElement && element.type === 'radio' && !element.checked) {
    if (element.name !== '') {
      const group = (element.form ?? element.ownerDocument).querySelectorAll<HTMLInputElement>(
        `input[type="radio"][name="${CSS.escape(element.name)}"]`,
      );
      return [...group].some((radio) => radio.checked && radio.form === element.form);
    }
  }
  return false;
}

/** The elements inside `container` that the Tab key stops at, in document order. */
export function tabbableElements(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter(
    (element) => !isOutOfTabOrder(element),
  );
}

/**
 * Moves focus to where a newly opened overlay should start: an element marked `data-autofocus`,
 * else the first tabbable element, else the container itself (which must then be focusable).
 * Scrolling is suppressed; an overlay positions itself.
 */
export function focusInitialElement(container: HTMLElement): void {
  const marked = container.querySelector<HTMLElement>('[data-autofocus]');
  const target = marked ?? tabbableElements(container)[0] ?? container;
  target.focus({ preventScroll: true });
}

/** The parts of a keyboard event the focus loop needs; DOM and React events both fit. */
export interface TabKeyEvent {
  readonly key: string;
  readonly shiftKey: boolean;
  preventDefault(): void;
}

/**
 * Keeps Tab and Shift+Tab inside `container` by wrapping from the last tabbable element to the
 * first and back. Call from a keydown handler. Returns whether it moved the focus itself.
 */
export function loopTabKey(event: TabKeyEvent, container: HTMLElement): boolean {
  if (event.key !== 'Tab') {
    return false;
  }
  const tabbable = tabbableElements(container);
  const first = tabbable[0];
  const last = tabbable.at(-1);
  if (first === undefined || last === undefined) {
    event.preventDefault();
    container.focus({ preventScroll: true });
    return true;
  }
  const active = container.ownerDocument.activeElement;
  const isOutside = active === container || !container.contains(active);
  if (event.shiftKey && (active === first || isOutside)) {
    event.preventDefault();
    last.focus({ preventScroll: true });
    return true;
  }
  if (!event.shiftKey && (active === last || isOutside)) {
    event.preventDefault();
    first.focus({ preventScroll: true });
    return true;
  }
  return false;
}

/**
 * Whether `element` currently shows a focus ring by the browser's own heuristic — true after
 * keyboard navigation, false after a pointer press. Lets script-driven hints (tooltips) follow
 * the same rule as `:focus-visible` styles.
 */
export function isFocusVisible(element: Element): boolean {
  try {
    return element.matches(':focus-visible');
  } catch {
    // An engine without the selector: showing the hint is the accessible default.
    return true;
  }
}
