// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ColorSwatchGroup } from './color-swatch-group';
import { changeValue, click, mount, query, queryAll, unmountAll } from './test-support/mount';

afterEach(unmountAll);

const COLORS = [
  { value: '#1c1b19', label: 'Black' },
  { value: '#D4342C', label: 'Red' },
  { value: '#2b4acb', label: 'Blue' },
];

describe('ColorSwatchGroup', () => {
  it('is a named radio group of named colours with the value checked', () => {
    mount(
      <ColorSwatchGroup
        label="Ink colour"
        colors={COLORS}
        value="#d4342c"
        onValueChange={() => {}}
      />,
    );
    expect(query('[role="radiogroup"]').getAttribute('aria-label')).toBe('Ink colour');
    const radios = queryAll<HTMLInputElement>('input[type="radio"]');
    expect(radios.map((radio) => radio.getAttribute('aria-label'))).toEqual([
      'Black',
      'Red',
      'Blue',
    ]);
    // Colours are compared without regard to case.
    expect(radios.map((radio) => radio.checked)).toEqual([false, true, false]);
    expect(queryAll('.color-swatch-selected')).toHaveLength(1);
    expect(queryAll('input[type="color"]')).toHaveLength(0);
  });

  it('reports the chosen colour', () => {
    const onValueChange = vi.fn();
    mount(
      <ColorSwatchGroup
        label="Ink colour"
        colors={COLORS}
        value="#1c1b19"
        onValueChange={onValueChange}
      />,
    );
    click(query('input[aria-label="Blue"]'));
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('#2b4acb');
  });

  it('offers a custom colour through the system picker', () => {
    const onValueChange = vi.fn();
    const mounted = mount(
      <ColorSwatchGroup
        label="Ink colour"
        colors={COLORS}
        value="#1c1b19"
        onValueChange={onValueChange}
        customColorLabel="Custom colour"
      />,
    );
    const picker = query<HTMLInputElement>('input[type="color"]');
    expect(picker.getAttribute('aria-label')).toBe('Custom colour');
    expect(picker.closest('.color-swatch-selected')).toBeNull();

    changeValue(picker, '#0e9aa7');
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('#0e9aa7');

    // A value outside the palette is the custom colour: its swatch is the selected one.
    mounted.rerender(
      <ColorSwatchGroup
        label="Ink colour"
        colors={COLORS}
        value="#0e9aa7"
        onValueChange={onValueChange}
        customColorLabel="Custom colour"
      />,
    );
    expect(
      query<HTMLInputElement>('input[type="color"]').closest('.color-swatch-selected'),
    ).not.toBeNull();
    expect(query<HTMLInputElement>('input[type="color"]').value).toBe('#0e9aa7');
    expect(queryAll<HTMLInputElement>('input[type="radio"]').some((radio) => radio.checked)).toBe(
      false,
    );
  });
});
