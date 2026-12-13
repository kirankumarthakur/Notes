// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  click,
  focus,
  mount,
  pointer,
  query,
  queryAll,
  unmountAll,
  update,
} from './test-support/mount';
import { createToastStore } from './toast-store';
import { ToastViewport } from './toast-viewport';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  unmountAll();
  vi.useRealTimers();
});

const advance = (ms: number) => update(() => vi.advanceTimersByTime(ms));
const titles = () => queryAll('.toast-title').map((title) => title.textContent);

describe('ToastViewport', () => {
  it('is a named, polite live region that exists before any toast does', () => {
    const store = createToastStore();
    mount(<ToastViewport store={store} label="Messages" />);
    const region = query('section');
    expect(region.getAttribute('aria-label')).toBe('Messages');
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.closest('.layer')?.className).toBe('layer layer-toast');
    expect(titles()).toEqual([]);
  });

  it('shows the store’s toasts, oldest first, and removes them as their time runs out', () => {
    const store = createToastStore();
    mount(<ToastViewport store={store} />);
    update(() => {
      store.show({ title: 'Exported', durationMs: 1_000 });
      store.show({ title: 'Imported', durationMs: 3_000 });
    });
    expect(titles()).toEqual(['Exported', 'Imported']);

    advance(1_100);
    expect(titles()).toEqual(['Imported']);
    advance(2_000);
    expect(titles()).toEqual([]);
    expect(store.get()).toEqual([]);
  });

  it('stops everyone’s time while the pointer is over the toasts', () => {
    const store = createToastStore();
    mount(<ToastViewport store={store} />);
    update(() => {
      store.show({ title: 'Exported', durationMs: 1_000 });
    });
    pointer(query('.toast'), 'pointerover');
    advance(30_000);
    expect(titles()).toEqual(['Exported']);

    pointer(query('.toast'), 'pointerout');
    advance(2_000);
    expect(titles()).toEqual([]);
  });

  it('resumes when the pointer turns up elsewhere without ever having left', () => {
    const store = createToastStore();
    mount(<ToastViewport store={store} />);
    update(() => {
      store.show({ title: 'First', durationMs: 0 });
      store.show({ title: 'Second', durationMs: 1_000 });
    });
    pointer(query('.toast'), 'pointerover');
    // The toast under the pointer is dismissed: its element goes without a leave event.
    click(query('.toast button[aria-label="Dismiss"]'));
    expect(titles()).toEqual(['Second']);
    advance(30_000);
    expect(titles()).toEqual(['Second']);

    pointer(document.body, 'pointermove');
    advance(2_000);
    expect(titles()).toEqual([]);
  });

  it('stops time while keyboard focus is inside', () => {
    const store = createToastStore();
    mount(<ToastViewport store={store} dismissLabel="Close" />);
    update(() => {
      store.show({ title: 'Exported', durationMs: 1_000 });
    });
    const close = query<HTMLButtonElement>('button[aria-label="Close"]');
    focus(close);
    advance(30_000);
    expect(titles()).toEqual(['Exported']);

    update(() => close.blur());
    advance(2_000);
    expect(titles()).toEqual([]);
  });

  it('runs a toast’s action and dismisses it', () => {
    const store = createToastStore();
    const onAction = vi.fn();
    mount(<ToastViewport store={store} />);
    update(() => {
      store.show({ title: 'Moved to trash', action: { label: 'Undo', onAction } });
    });
    click(query('.toast-action'));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(titles()).toEqual([]);
  });
});
