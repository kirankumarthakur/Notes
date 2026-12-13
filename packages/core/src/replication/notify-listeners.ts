/**
 * Calls every listener with `value`, even if one of them throws; the first error is rethrown
 * once all have been called.
 *
 * A document's listeners are independent parties — the log that persists updates, the views that
 * repaint — and a failure in one must not keep an update from reaching another.
 */
export function notifyListeners<Value>(
  listeners: Iterable<(value: Value) => void>,
  value: Value,
): void {
  const errors: unknown[] = [];
  // Copied first: a listener may unsubscribe itself, or subscribe another, while being called.
  for (const listener of [...listeners]) {
    try {
      listener(value);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) {
    throw errors[0];
  }
}
