import { describe, expect, it, vi } from 'vitest';
import { createStore } from './store';

describe('createStore', () => {
  it('holds the initial state', () => {
    const initial = { count: 1 };
    expect(createStore(initial).get()).toBe(initial);
  });

  it('replaces the state and notifies synchronously with the new and the previous state', () => {
    const store = createStore(1);
    const listener = vi.fn();
    store.subscribe(listener);

    store.set(2);

    expect(store.get()).toBe(2);
    expect(listener).toHaveBeenCalledExactlyOnceWith(2, 1);
  });

  it('does not notify when set to the identical value', () => {
    const state = { count: 1 };
    const store = createStore(state);
    const listener = vi.fn();
    store.subscribe(listener);

    store.set(state);
    store.update((current) => current);

    expect(listener).not.toHaveBeenCalled();
  });

  it('treats NaN as identical to NaN and notifies for an equal but distinct object', () => {
    const numbers = createStore(Number.NaN);
    const numberListener = vi.fn();
    numbers.subscribe(numberListener);
    numbers.set(Number.NaN);
    expect(numberListener).not.toHaveBeenCalled();

    const objects = createStore({ count: 1 });
    const objectListener = vi.fn();
    objects.subscribe(objectListener);
    objects.set({ count: 1 });
    expect(objectListener).toHaveBeenCalledTimes(1);
  });

  it('updates from the current state', () => {
    const store = createStore({ count: 1 });
    store.update((current) => ({ count: current.count + 1 }));
    store.update((current) => ({ count: current.count + 1 }));
    expect(store.get()).toEqual({ count: 3 });
  });

  it('notifies listeners in subscription order', () => {
    const store = createStore(0);
    const calls: string[] = [];
    store.subscribe(() => calls.push('first'));
    store.subscribe(() => calls.push('second'));
    store.set(1);
    expect(calls).toEqual(['first', 'second']);
  });

  it('stops notifying a listener once it has unsubscribed', () => {
    const store = createStore(0);
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);

    store.set(1);
    unsubscribe();
    unsubscribe();
    store.set(2);

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps two subscriptions of the same function independent', () => {
    const store = createStore(0);
    const listener = vi.fn();
    const unsubscribeFirst = store.subscribe(listener);
    store.subscribe(listener);

    store.set(1);
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribeFirst();
    store.set(2);
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('does not call a listener that another listener removed during the same notification', () => {
    const store = createStore(0);
    const removed = vi.fn();
    let unsubscribeRemoved = (): void => {};
    store.subscribe(() => unsubscribeRemoved());
    unsubscribeRemoved = store.subscribe(removed);

    store.set(1);

    expect(removed).not.toHaveBeenCalled();
  });

  it('first tells a listener added during a notification about the next change', () => {
    const store = createStore(0);
    const late = vi.fn();
    const unsubscribe = store.subscribe(() => {
      store.subscribe(late);
      unsubscribe();
    });

    store.set(1);
    expect(late).not.toHaveBeenCalled();

    store.set(2);
    expect(late).toHaveBeenCalledExactlyOnceWith(2, 1);
  });

  it('delivers a nested change to everyone and abandons the overtaken notification', () => {
    const store = createStore(0);
    const seenByFirst: number[] = [];
    const seenBySecond: number[] = [];
    store.subscribe((state) => {
      seenByFirst.push(state);
      if (state === 1) {
        store.set(2);
      }
    });
    store.subscribe((state) => seenBySecond.push(state));

    store.set(1);

    expect(store.get()).toBe(2);
    expect(seenByFirst).toEqual([1, 2]);
    expect(seenBySecond).toEqual([2]);
  });
});
