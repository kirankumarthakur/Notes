// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { click, mount, query, queryAll, unmountAll, update } from './test-support/mount';
import { Toast } from './toast';
import type { ToastRecord } from './toast-store';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  unmountAll();
  vi.useRealTimers();
});

function record(overrides: Partial<ToastRecord> = {}): ToastRecord {
  return {
    id: 'toast-1',
    title: 'Page moved to trash',
    text: undefined,
    tone: 'neutral',
    action: undefined,
    durationMs: 5_000,
    ...overrides,
  };
}

const advance = (ms: number) => update(() => vi.advanceTimersByTime(ms));

describe('Toast', () => {
  it('shows its title, text and tone', () => {
    mount(
      <ol>
        <Toast
          toast={record({ text: 'It stays there for 30 days.', tone: 'warning' })}
          onDismiss={() => {}}
        />
      </ol>,
    );
    const toast = query('li');
    expect(toast.className).toBe('toast toast-warning');
    expect(query('.toast-title').textContent).toBe('Page moved to trash');
    expect(query('.toast-text').textContent).toBe('It stays there for 30 days.');
    expect(queryAll('.toast-action')).toHaveLength(0);
  });

  it('dismisses itself when its time is up', () => {
    const onDismiss = vi.fn();
    mount(
      <ol>
        <Toast toast={record()} onDismiss={onDismiss} />
      </ol>,
    );
    advance(4_900);
    expect(onDismiss).not.toHaveBeenCalled();
    advance(200);
    expect(onDismiss).toHaveBeenCalledExactlyOnceWith('toast-1');
  });

  it('stays until dismissed when its duration is 0', () => {
    const onDismiss = vi.fn();
    mount(
      <ol>
        <Toast toast={record({ durationMs: 0 })} onDismiss={onDismiss} dismissLabel="Close" />
      </ol>,
    );
    advance(60_000);
    expect(onDismiss).not.toHaveBeenCalled();

    click(query('button[aria-label="Close"]'));
    expect(onDismiss).toHaveBeenCalledExactlyOnceWith('toast-1');
  });

  it('does not count paused time, and stays a moment after resuming', () => {
    const onDismiss = vi.fn();
    const toast = record();
    const mounted = mount(
      <ol>
        <Toast toast={toast} onDismiss={onDismiss} />
      </ol>,
    );
    advance(4_500);
    mounted.rerender(
      <ol>
        <Toast toast={toast} onDismiss={onDismiss} isPaused />
      </ol>,
    );
    advance(60_000);
    expect(onDismiss).not.toHaveBeenCalled();

    mounted.rerender(
      <ol>
        <Toast toast={toast} onDismiss={onDismiss} />
      </ol>,
    );
    // Half a second was left; it gets a little more so that it does not vanish at once.
    advance(1_000);
    expect(onDismiss).not.toHaveBeenCalled();
    advance(1_000);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('runs its action and then dismisses', () => {
    const calls: string[] = [];
    mount(
      <ol>
        <Toast
          toast={record({ action: { label: 'Undo', onAction: () => calls.push('action') } })}
          onDismiss={() => calls.push('dismiss')}
        />
      </ol>,
    );
    const action = query('.toast-action');
    expect(action.textContent).toBe('Undo');
    click(action);
    expect(calls).toEqual(['action', 'dismiss']);
  });

  it('starts its time afresh when replaced under the same id', () => {
    const onDismiss = vi.fn();
    const mounted = mount(
      <ol>
        <Toast toast={record()} onDismiss={onDismiss} />
      </ol>,
    );
    advance(4_000);
    mounted.rerender(
      <ol>
        <Toast toast={record({ title: 'Sync failed again' })} onDismiss={onDismiss} />
      </ol>,
    );
    advance(4_000);
    expect(onDismiss).not.toHaveBeenCalled();
    advance(1_100);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
