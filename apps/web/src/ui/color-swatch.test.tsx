// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ColorSwatch } from './color-swatch';
import { click, mount, query, unmountAll } from './test-support/mount';

afterEach(unmountAll);

describe('ColorSwatch', () => {
  it('is a button named after its colour', () => {
    const onClick = vi.fn();
    mount(<ColorSwatch color="#2b4acb" label="Blue" onClick={onClick} />);
    const button = query<HTMLButtonElement>('button');
    expect(button.getAttribute('aria-label')).toBe('Blue');
    expect(button.style.getPropertyValue('--color-swatch-value')).toBe('#2b4acb');
    expect(button.hasAttribute('aria-pressed')).toBe(false);

    click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('is a toggle when given a selected state', () => {
    const mounted = mount(<ColorSwatch color="#fff" label="White" isSelected={false} />);
    expect(query('button').getAttribute('aria-pressed')).toBe('false');
    expect(query('button').classList.contains('color-swatch-selected')).toBe(false);

    mounted.rerender(<ColorSwatch color="#fff" label="White" isSelected />);
    expect(query('button').getAttribute('aria-pressed')).toBe('true');
    expect(query('button').classList.contains('color-swatch-selected')).toBe(true);
  });
});
