// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  focus,
  keyDown,
  mount,
  pointer,
  query,
  queryAll,
  unmountAll,
  update,
} from './test-support/mount';
import { Tooltip } from './tooltip';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  unmountAll();
  vi.useRealTimers();
});

function mountTooltip(isLabel = false) {
  const onPointerDown = vi.fn();
  mount(
    <Tooltip content="Synced 2 minutes ago" shortcut="Ctrl+S" isLabel={isLabel}>
      <button type="button" aria-describedby="other" onPointerDown={onPointerDown}>
        Synced
      </button>
    </Tooltip>,
  );
  return { anchor: query<HTMLButtonElement>('button'), onPointerDown };
}

const tooltips = () => queryAll('[role="tooltip"]');

describe('Tooltip', () => {
  it('shows after the pointer has rested on the anchor, and hides when it leaves', () => {
    const { anchor } = mountTooltip();
    pointer(anchor, 'pointerover');
    expect(tooltips()).toHaveLength(0);

    update(() => vi.advanceTimersByTime(600));
    expect(tooltips()).toHaveLength(1);
    expect(query('[role="tooltip"]').textContent).toBe('Synced 2 minutes agoCtrl+S');

    pointer(anchor, 'pointerout');
    expect(tooltips()).toHaveLength(0);
  });

  it('does not show if the pointer leaves before the delay is over', () => {
    const { anchor } = mountTooltip();
    pointer(anchor, 'pointerover');
    update(() => vi.advanceTimersByTime(200));
    pointer(anchor, 'pointerout');
    update(() => vi.advanceTimersByTime(1000));
    expect(tooltips()).toHaveLength(0);
  });

  it('shows for a hovering pen but never for touch', () => {
    const { anchor } = mountTooltip();
    pointer(anchor, 'pointerover', 'touch');
    update(() => vi.advanceTimersByTime(2000));
    expect(tooltips()).toHaveLength(0);
    pointer(anchor, 'pointerout', 'touch');

    pointer(anchor, 'pointerover', 'pen');
    update(() => vi.advanceTimersByTime(2000));
    expect(tooltips()).toHaveLength(1);
  });

  it('hides on a press and keeps the anchor’s own handlers working', () => {
    const { anchor, onPointerDown } = mountTooltip();
    pointer(anchor, 'pointerover');
    update(() => vi.advanceTimersByTime(600));
    pointer(anchor, 'pointerdown');

    expect(tooltips()).toHaveLength(0);
    expect(onPointerDown).toHaveBeenCalledTimes(1);
  });

  it('shows on focus and hides on Escape and on blur', () => {
    const { anchor } = mountTooltip();
    focus(anchor);
    expect(tooltips()).toHaveLength(1);

    keyDown(anchor, 'Escape');
    expect(tooltips()).toHaveLength(0);

    update(() => anchor.blur());
    focus(anchor);
    expect(tooltips()).toHaveLength(1);
    update(() => anchor.blur());
    expect(tooltips()).toHaveLength(0);
  });

  it('describes the anchor while open, in addition to what already describes it', () => {
    const { anchor } = mountTooltip();
    expect(anchor.getAttribute('aria-describedby')).toBe('other');
    focus(anchor);
    const tooltip = query('[role="tooltip"]');
    expect(anchor.getAttribute('aria-describedby')).toBe(`other ${tooltip.id}`);
  });

  it('does not describe the anchor when it only repeats its name', () => {
    const { anchor } = mountTooltip(true);
    focus(anchor);
    expect(tooltips()).toHaveLength(1);
    expect(anchor.getAttribute('aria-describedby')).toBe('other');
  });

  it('never shows when disabled', () => {
    mount(
      <Tooltip content="Hint" isDisabled>
        <button type="button">Anchor</button>
      </Tooltip>,
    );
    focus(query('button'));
    expect(tooltips()).toHaveLength(0);
  });
});
