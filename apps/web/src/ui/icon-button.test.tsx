// @vitest-environment happy-dom
import { Undo2 } from 'lucide-react';
import { createRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IconButton } from './icon-button';
import { click, focus, mount, query, queryAll, unmountAll } from './test-support/mount';

afterEach(unmountAll);

describe('IconButton', () => {
  it('is named by its label and shows the icon', () => {
    mount(<IconButton label="Undo" icon={Undo2} />);
    const button = query<HTMLButtonElement>('button');
    expect(button.getAttribute('aria-label')).toBe('Undo');
    expect(button.type).toBe('button');
    expect(button.querySelector('svg.icon-lg')).not.toBeNull();
    expect(button.hasAttribute('aria-pressed')).toBe(false);
  });

  it('is a toggle when given a pressed state', () => {
    const mounted = mount(<IconButton label="Finger draws" icon={Undo2} isPressed={false} />);
    expect(query('button').getAttribute('aria-pressed')).toBe('false');
    mounted.rerender(<IconButton label="Finger draws" icon={Undo2} isPressed />);
    expect(query('button').getAttribute('aria-pressed')).toBe('true');
  });

  it('explains itself in a tooltip with the shortcut, without describing itself twice', () => {
    mount(<IconButton label="Undo" icon={Undo2} shortcut="Ctrl+Z" />);
    const button = query('button');
    focus(button);
    expect(query('[role="tooltip"]').textContent).toBe('UndoCtrl+Z');
    expect(button.hasAttribute('aria-describedby')).toBe(false);
  });

  it('shows no tooltip when told not to, or while it has a menu open', () => {
    const mounted = mount(<IconButton label="Dismiss" icon={Undo2} hasTooltip={false} />);
    focus(query('button'));
    expect(queryAll('[role="tooltip"]')).toHaveLength(0);

    mounted.rerender(<IconButton label="More" icon={Undo2} aria-expanded />);
    expect(queryAll('[role="tooltip"]')).toHaveLength(0);
  });

  it('passes on presses, the caller’s ref and custom content', () => {
    const onClick = vi.fn();
    const ref = createRef<HTMLButtonElement>();
    mount(
      <IconButton label="Blue pen" ref={ref} onClick={onClick} variant="secondary">
        <span data-testid="glyph" />
      </IconButton>,
    );
    const button = query<HTMLButtonElement>('button');
    click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(ref.current).toBe(button);
    expect(button.querySelector('[data-testid="glyph"]')).not.toBeNull();
    expect(button.classList.contains('icon-button-secondary')).toBe(true);
  });
});
