// @vitest-environment happy-dom
import { Pen } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SegmentedControl } from './segmented-control';
import { click, mount, query, queryAll, unmountAll } from './test-support/mount';

afterEach(unmountAll);

const OPTIONS = [
  { value: 'stroke', label: 'Stroke' },
  { value: 'precise', label: 'Precise' },
  { value: 'area', label: 'Area', isDisabled: true },
] as const;

describe('SegmentedControl', () => {
  it('is a named radio group with one radio per option, the value checked', () => {
    mount(
      <SegmentedControl
        label="Eraser mode"
        options={OPTIONS}
        value="precise"
        onValueChange={() => {}}
      />,
    );
    const group = query('[role="radiogroup"]');
    expect(group.getAttribute('aria-label')).toBe('Eraser mode');

    const radios = queryAll<HTMLInputElement>('input[type="radio"]');
    expect(radios.map((radio) => radio.value)).toEqual(['stroke', 'precise', 'area']);
    expect(radios.map((radio) => radio.checked)).toEqual([false, true, false]);
    expect(new Set(radios.map((radio) => radio.name)).size).toBe(1);
    expect(radios[2]?.disabled).toBe(true);
    expect(radios[0]?.closest('label')?.textContent).toBe('Stroke');
  });

  it('reports the chosen value', () => {
    const onValueChange = vi.fn();
    mount(
      <SegmentedControl
        label="Eraser mode"
        options={OPTIONS}
        value="precise"
        onValueChange={onValueChange}
      />,
    );
    click(query('input[value="stroke"]'));
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('stroke');
  });

  it('gives separate groups separate names', () => {
    mount(
      <>
        <SegmentedControl label="One" options={OPTIONS} value="stroke" onValueChange={() => {}} />
        <SegmentedControl label="Two" options={OPTIONS} value="stroke" onValueChange={() => {}} />
      </>,
    );
    expect(new Set(queryAll<HTMLInputElement>('input').map((radio) => radio.name)).size).toBe(2);
  });

  it('keeps the label as the name of an icon-only segment', () => {
    mount(
      <SegmentedControl
        label="Tool"
        options={[{ value: 'pen', label: 'Pen', icon: Pen, isLabelHidden: true }]}
        value="pen"
        onValueChange={() => {}}
        isFullWidth
      />,
    );
    const segment = query('.segmented-control-segment');
    expect(segment.querySelector('svg')).not.toBeNull();
    expect(segment.querySelector('.visually-hidden')?.textContent).toBe('Pen');
    expect(query('[role="radiogroup"]').classList.contains('segmented-control-full-width')).toBe(
      true,
    );
  });
});
