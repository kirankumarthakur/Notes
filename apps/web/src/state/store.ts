/**
 * The smallest observable state container the app needs. Sessions and the app model expose their
 * state through stores; components read them with `useStore`. A store holds one immutable value:
 * to change it, replace it.
 */

/** Called synchronously after the state has changed. */
export type StoreListener<T> = (state: T, previousState: T) => void;

/** The read side of a store: what a component or a derived computation needs. */
export interface ReadableStore<T> {
  /** The current state. Stable between changes: the same reference until `set` replaces it. */
  get(): T;
  /**
   * Registers a listener that runs synchronously after every change and returns the function
   * that removes it. Subscribing the same function twice gives two independent subscriptions.
   */
  subscribe(listener: StoreListener<T>): () => void;
}

/** A store that its owner can also write. */
export interface Store<T> extends ReadableStore<T> {
  /** Replaces the state. Setting the value the store already holds (`Object.is`) does nothing. */
  set(next: T): void;
  /** Replaces the state with a function of the current one. Return the same value to bail out. */
  update(updater: (current: T) => T): void;
}

/**
 * Creates a store holding `initial`.
 *
 * Listeners are notified synchronously, in subscription order, and only when the new state is
 * not identical (`Object.is`) to the old one. A listener removed while a notification is under
 * way is not called by it; one added meanwhile first hears of the next change. If a listener
 * itself sets the store, every listener is told of that newer state immediately and the outer
 * notification stops, so nobody is handed a state that is already out of date.
 */
export function createStore<T>(initial: T): Store<T> {
  let state = initial;
  // Counts changes so that a notification can tell it has been overtaken by a nested one.
  let changeCount = 0;
  // One entry object per subscription, so the same function can subscribe more than once.
  const subscriptions = new Set<{ readonly listener: StoreListener<T> }>();

  const set = (next: T): void => {
    if (Object.is(next, state)) {
      return;
    }
    const previousState = state;
    state = next;
    changeCount += 1;
    const notifiedChange = changeCount;
    for (const subscription of [...subscriptions]) {
      if (!subscriptions.has(subscription)) {
        continue;
      }
      subscription.listener(next, previousState);
      if (changeCount !== notifiedChange) {
        return;
      }
    }
  };

  return {
    get: () => state,
    set,
    update: (updater) => {
      set(updater(state));
    },
    subscribe: (listener) => {
      const subscription = { listener };
      subscriptions.add(subscription);
      return () => {
        subscriptions.delete(subscription);
      };
    },
  };
}
