// @vitest-environment happy-dom
import { act } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import type { Root } from 'react-dom/client';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createStore } from './store';
import type { Store, StoreListener } from './store';
import { isShallowEqual, useStore } from './use-store';

interface Session {
  readonly title: string;
  readonly pages: readonly string[];
  readonly zoom: number;
}

const INITIAL: Session = { title: 'Algebra', pages: ['one', 'two'], zoom: 1 };

let root: Root | null = null;
let container: HTMLElement | null = null;

function mount(node: ReactNode): HTMLElement {
  const element = document.createElement('div');
  document.body.append(element);
  container = element;
  const created = createRoot(element);
  root = created;
  act(() => created.render(node));
  return element;
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

describe('useStore', () => {
  it('renders the whole state and follows changes', () => {
    const store = createStore(INITIAL);
    function Title() {
      return <h1>{useStore(store).title}</h1>;
    }
    const element = mount(<Title />);
    expect(element.textContent).toBe('Algebra');

    act(() => store.update((session) => ({ ...session, title: 'Geometry' })));
    expect(element.textContent).toBe('Geometry');
  });

  it('re-renders only when the selected value changes', () => {
    const store = createStore(INITIAL);
    let renderCount = 0;
    function Title() {
      renderCount += 1;
      return <h1>{useStore(store, (session) => session.title)}</h1>;
    }
    const element = mount(<Title />);
    const rendersAfterMount = renderCount;

    act(() => store.update((session) => ({ ...session, zoom: 2 })));
    expect(renderCount).toBe(rendersAfterMount);

    act(() => store.update((session) => ({ ...session, title: 'Geometry' })));
    expect(renderCount).toBe(rendersAfterMount + 1);
    expect(element.textContent).toBe('Geometry');
  });

  it('keeps a derived object stable while its contents are shallowly equal', () => {
    const store = createStore(INITIAL);
    const selections: unknown[] = [];
    let renderCount = 0;
    function Summary() {
      renderCount += 1;
      // A fresh object on every call: without a stable result this would loop forever.
      const summary = useStore(store, (session) => ({
        title: session.title,
        pageCount: session.pages.length,
      }));
      selections.push(summary);
      return (
        <p>
          {summary.title} ({summary.pageCount})
        </p>
      );
    }
    const element = mount(<Summary />);
    const rendersAfterMount = renderCount;
    const firstSelection = selections[0];

    act(() => store.update((session) => ({ ...session, zoom: 3 })));
    expect(renderCount).toBe(rendersAfterMount);

    act(() => store.update((session) => ({ ...session, pages: [...session.pages, 'three'] })));
    expect(element.textContent).toBe('Algebra (3)');
    expect(selections.at(-1)).not.toBe(firstSelection);
    expect(selections.slice(0, -1).every((selection) => selection === firstSelection)).toBe(true);
  });

  it('keeps the selection stable across re-renders caused by something else', () => {
    const store = createStore(INITIAL);
    const selections: unknown[] = [];
    function Pages({ prefix }: { prefix: string }) {
      const upperCased = useStore(store, (session) =>
        session.pages.map((page) => page.toUpperCase()),
      );
      selections.push(upperCased);
      return (
        <p>
          {prefix}
          {upperCased.join(',')}
        </p>
      );
    }
    const element = mount(<Pages prefix="a:" />);
    act(() => root?.render(<Pages prefix="b:" />));

    expect(element.textContent).toBe('b:ONE,TWO');
    expect(new Set(selections).size).toBe(1);
  });

  it('honours a custom equality function', () => {
    const store = createStore(INITIAL);
    let renderCount = 0;
    function Zoom() {
      renderCount += 1;
      const zoom = useStore(
        store,
        (session) => session.zoom,
        (previous, next) => Math.round(previous) === Math.round(next),
      );
      return <output>{zoom}</output>;
    }
    const element = mount(<Zoom />);
    const rendersAfterMount = renderCount;

    act(() => store.update((session) => ({ ...session, zoom: 1.2 })));
    expect(renderCount).toBe(rendersAfterMount);
    expect(element.textContent).toBe('1');

    act(() => store.update((session) => ({ ...session, zoom: 1.8 })));
    expect(element.textContent).toBe('1.8');
  });

  it('follows a different store when the store changes', () => {
    const first = createStore(INITIAL);
    const second = createStore({ ...INITIAL, title: 'Physics' });
    function Title({ store }: { store: Store<Session> }) {
      return <h1>{useStore(store, (session) => session.title)}</h1>;
    }
    const element = mount(<Title store={first} />);
    act(() => root?.render(<Title store={second} />));
    expect(element.textContent).toBe('Physics');

    act(() => first.update((session) => ({ ...session, title: 'Ignored' })));
    expect(element.textContent).toBe('Physics');

    act(() => second.update((session) => ({ ...session, title: 'Chemistry' })));
    expect(element.textContent).toBe('Chemistry');
  });

  it('unsubscribes on unmount', () => {
    const store = createStore(INITIAL);
    let subscriptionCount = 0;
    const counting = {
      get: store.get,
      subscribe: (listener: StoreListener<Session>) => {
        subscriptionCount += 1;
        const unsubscribe = store.subscribe(listener);
        return () => {
          subscriptionCount -= 1;
          unsubscribe();
        };
      },
    };
    function Title() {
      return <h1>{useStore(counting).title}</h1>;
    }
    mount(<Title />);
    expect(subscriptionCount).toBe(1);

    act(() => root?.unmount());
    root = null;
    expect(subscriptionCount).toBe(0);
  });
});

describe('isShallowEqual', () => {
  it('compares one level of plain objects and arrays', () => {
    const shared = { nested: true };
    expect(isShallowEqual(1, 1)).toBe(true);
    expect(isShallowEqual({ a: 1, b: shared }, { a: 1, b: shared })).toBe(true);
    expect(isShallowEqual([1, shared], [1, shared])).toBe(true);
    expect(isShallowEqual({ a: { nested: true } }, { a: { nested: true } })).toBe(false);
    expect(isShallowEqual({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(isShallowEqual({ a: undefined }, { b: undefined })).toBe(false);
    expect(isShallowEqual([1, 2], { 0: 1, 1: 2 })).toBe(false);
    expect(isShallowEqual(null, {})).toBe(false);
    expect(isShallowEqual(new Date(0), new Date(0))).toBe(false);
    expect(isShallowEqual(new Map(), new Map())).toBe(false);
  });
});
