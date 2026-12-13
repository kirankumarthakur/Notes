// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Switch } from './switch';
import { click, mount, query, unmountAll } from './test-support/mount';

afterEach(unmountAll);

describe('Switch', () => {
  it('is a switch named by its label and described by its hint', () => {
    mount(
      <Switch
        label="Draw under text"
        hint="Strokes go beneath text blocks."
        isChecked={false}
        onCheckedChange={() => {}}
      />,
    );
    const input = query<HTMLInputElement>('input');
    expect(input.getAttribute('role')).toBe('switch');
    expect(input.checked).toBe(false);
    expect(input.closest('label')?.textContent).toContain('Draw under text');
    expect(document.getElementById(input.getAttribute('aria-describedby') ?? '')?.textContent).toBe(
      'Strokes go beneath text blocks.',
    );
  });

  it('reports the new state when pressed and follows its prop', () => {
    const onCheckedChange = vi.fn();
    const mounted = mount(
      <Switch label="Finger draws" isChecked={false} onCheckedChange={onCheckedChange} />,
    );
    click(query('input'));
    expect(onCheckedChange).toHaveBeenCalledExactlyOnceWith(true);

    mounted.rerender(<Switch label="Finger draws" isChecked onCheckedChange={onCheckedChange} />);
    expect(query<HTMLInputElement>('input').checked).toBe(true);
  });

  it('lays out as a settings row on request and can be disabled', () => {
    mount(
      <Switch label="Lock" layout="row" isChecked={false} onCheckedChange={() => {}} disabled />,
    );
    expect(query('label').classList.contains('switch-row')).toBe(true);
    expect(query<HTMLInputElement>('input').disabled).toBe(true);
  });
});
