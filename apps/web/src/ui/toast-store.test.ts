import { describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_TOAST_DURATION_MS,
  DEFAULT_TOAST_WITH_ACTION_DURATION_MS,
  createToastStore,
} from './toast-store';

describe('createToastStore', () => {
  it('starts empty', () => {
    expect(createToastStore().get()).toEqual([]);
  });

  it('shows toasts oldest first with defaults filled in', () => {
    const toasts = createToastStore();
    const firstId = toasts.show({ title: 'Exported' });
    const secondId = toasts.show({ title: 'Could not open', tone: 'danger', text: 'Try again.' });

    expect(firstId).not.toBe(secondId);
    expect(toasts.get()).toEqual([
      {
        id: firstId,
        title: 'Exported',
        text: undefined,
        tone: 'neutral',
        action: undefined,
        durationMs: DEFAULT_TOAST_DURATION_MS,
      },
      {
        id: secondId,
        title: 'Could not open',
        text: 'Try again.',
        tone: 'danger',
        action: undefined,
        durationMs: DEFAULT_TOAST_DURATION_MS,
      },
    ]);
  });

  it('gives a toast with an action more time, and honours an explicit duration', () => {
    const toasts = createToastStore();
    toasts.show({ title: 'Moved to trash', action: { label: 'Undo', onAction: () => {} } });
    toasts.show({ title: 'Sticky', durationMs: 0 });
    expect(toasts.get().map((toast) => toast.durationMs)).toEqual([
      DEFAULT_TOAST_WITH_ACTION_DURATION_MS,
      0,
    ]);
  });

  it('notifies subscribers on show and dismiss, and not for an unknown id', () => {
    const toasts = createToastStore();
    const listener = vi.fn();
    toasts.subscribe(listener);

    const id = toasts.show({ title: 'Exported' });
    toasts.dismiss('no-such-toast');
    toasts.dismiss(id);

    expect(listener).toHaveBeenCalledTimes(2);
    expect(toasts.get()).toEqual([]);
  });

  it('replaces a toast shown again under the same id, keeping its place', () => {
    const toasts = createToastStore();
    toasts.show({ id: 'sync', title: 'Sync failed' });
    toasts.show({ title: 'Exported' });
    const id = toasts.show({ id: 'sync', title: 'Sync failed again', tone: 'danger' });

    expect(id).toBe('sync');
    expect(toasts.get().map((toast) => toast.title)).toEqual(['Sync failed again', 'Exported']);
  });

  it('drops the oldest toasts beyond the maximum', () => {
    const toasts = createToastStore({ maxToasts: 2 });
    toasts.show({ title: 'one' });
    toasts.show({ title: 'two' });
    toasts.show({ title: 'three' });
    expect(toasts.get().map((toast) => toast.title)).toEqual(['two', 'three']);
  });

  it('clears everything, without notifying when already empty', () => {
    const toasts = createToastStore();
    toasts.show({ title: 'one' });
    toasts.show({ title: 'two' });
    const listener = vi.fn();
    toasts.subscribe(listener);

    toasts.clear();
    toasts.clear();

    expect(toasts.get()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('rejects programmer errors', () => {
    expect(() => createToastStore({ maxToasts: 0 })).toThrow(RangeError);
    expect(() => createToastStore().show({ title: 'x', durationMs: -1 })).toThrow(RangeError);
    expect(() => createToastStore().show({ title: 'x', durationMs: Number.NaN })).toThrow(
      RangeError,
    );
  });
});
