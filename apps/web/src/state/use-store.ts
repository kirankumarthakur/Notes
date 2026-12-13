import { useRef, useSyncExternalStore } from 'react';
import type { ReadableStore } from './store';

/**
 * Shallow equality: identical values, or two plain objects / two arrays whose own enumerable
 * properties are pairwise identical. This is what makes a selector that builds a fresh object or
 * array on every call safe to use with `useStore`.
 */
export function isShallowEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (typeof left !== 'object' || typeof right !== 'object' || left === null || right === null) {
    return false;
  }
  // Only plain objects and arrays are compared by content. A Date, Map or class instance keeps
  // its state where own keys do not show it, so two of them are equal only when identical.
  const prototype: unknown = Object.getPrototypeOf(left);
  if (prototype !== Object.getPrototypeOf(right)) {
    return false;
  }
  if (prototype !== Object.prototype && prototype !== Array.prototype && prototype !== null) {
    return false;
  }
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) {
    return false;
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  return leftKeys.every(
    (key) => Object.hasOwn(rightRecord, key) && Object.is(leftRecord[key], rightRecord[key]),
  );
}

interface SelectionCache<T, S> {
  readonly state: T;
  readonly selector: (state: T) => S;
  readonly selection: S;
}

const selectIdentity = <T>(state: T): T => state;

/**
 * Reads a store from a component and re-renders the component when what it reads changes.
 *
 * Without a selector the component sees the whole state. With one it sees `selector(state)` and
 * re-renders only when that result changes according to `isEqual` (shallow equality by default):
 * while results stay equal the hook keeps returning the first of them, so the value is stable
 * for dependency arrays and memoised children. The selector may be an inline function; it must be
 * pure.
 */
export function useStore<T>(store: ReadableStore<T>): T;
export function useStore<T, S>(
  store: ReadableStore<T>,
  selector: (state: T) => S,
  isEqual?: (previous: S, next: S) => boolean,
): S;
export function useStore<T, S>(
  store: ReadableStore<T>,
  selector: (state: T) => S = selectIdentity as unknown as (state: T) => S,
  isEqual: (previous: S, next: S) => boolean = isShallowEqual,
): S {
  // A memo of the last selection. It lives in a ref rather than in useMemo because an inline
  // selector has a new identity on every render, and the previous selection must survive that
  // for the result to stay stable. Writing it during render is safe: it is a pure cache.
  const cacheRef = useRef<SelectionCache<T, S> | null>(null);

  const getSelection = (): S => {
    const state = store.get();
    const cache = cacheRef.current;
    if (cache !== null && cache.selector === selector && Object.is(cache.state, state)) {
      return cache.selection;
    }
    const next = selector(state);
    const selection = cache !== null && isEqual(cache.selection, next) ? cache.selection : next;
    cacheRef.current = { state, selector, selection };
    return selection;
  };

  return useSyncExternalStore(store.subscribe, getSelection, getSelection);
}
