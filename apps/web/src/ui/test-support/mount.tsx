import { act } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';

/**
 * A minimal harness for component tests in happy-dom: mount, interact inside `act`, clean up.
 * Real layout, real focus heuristics and trusted pointer input are the Playwright suite's job
 * (`e2e/ui-harness.spec.ts`); these tests cover structure, ARIA wiring and state logic.
 */

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export interface Mounted {
  readonly container: HTMLElement;
  rerender(node: ReactNode): void;
  unmount(): void;
}

const mountedRoots = new Set<{ root: Root; container: HTMLElement }>();

/** Renders `node` into a fresh element appended to the document body. */
export function mount(node: ReactNode): Mounted {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const entry = { root, container };
  mountedRoots.add(entry);
  act(() => root.render(node));
  return {
    container,
    rerender: (next) => act(() => root.render(next)),
    unmount: () => {
      if (mountedRoots.delete(entry)) {
        act(() => root.unmount());
        container.remove();
      }
    },
  };
}

/** Unmounts everything `mount` created. Call from `afterEach`. */
export function unmountAll(): void {
  for (const entry of [...mountedRoots]) {
    mountedRoots.delete(entry);
    act(() => entry.root.unmount());
    entry.container.remove();
  }
}

/** Finds one element in the whole document (overlays render outside their container). */
export function query<TElement extends Element = HTMLElement>(selector: string): TElement {
  const element = document.querySelector<TElement>(selector);
  if (element === null) {
    throw new Error(`No element matches ${selector}`);
  }
  return element;
}

/** All elements in the document that match. */
export function queryAll<TElement extends Element = HTMLElement>(selector: string): TElement[] {
  return [...document.querySelectorAll<TElement>(selector)];
}

/** Clicks an element the way a press or Enter does. */
export function click(element: Element): void {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

/** Sends a keydown to an element; returns the event so that `defaultPrevented` can be checked. */
export function keyDown(
  element: Element,
  key: string,
  init: KeyboardEventInit = {},
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  act(() => {
    element.dispatchEvent(event);
  });
  return event;
}

/** Sends a pointer event of the given type and pointer kind. */
export function pointer(
  element: Element | Document,
  type: string,
  pointerType: 'mouse' | 'pen' | 'touch' = 'mouse',
): void {
  act(() => {
    element.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerType }));
  });
}

/** Moves focus as the user would, flushing the resulting updates. */
export function focus(element: HTMLElement): void {
  act(() => element.focus());
}

/** Types into a controlled input, text area or select so that React notices the change. */
export function changeValue(
  element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
): void {
  const prototype = Object.getPrototypeOf(element) as object;
  const setValue = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  act(() => {
    setValue?.call(element, value);
    const type = element instanceof HTMLSelectElement ? 'change' : 'input';
    element.dispatchEvent(new Event(type, { bubbles: true }));
  });
}

/** Runs a callback that changes state outside React's own event handling. */
export function update(callback: () => void): void {
  act(callback);
}
