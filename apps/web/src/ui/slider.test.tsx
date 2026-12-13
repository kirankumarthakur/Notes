// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Slider } from './slider';
import { changeValue, mount, query, unmountAll } from './test-support/mount';

afterEach(unmountAll);

describe('Slider', () => {
  it('is a labelled range input with its value shown and announced', () => {
    mount(
      <Slider
        label="Width"
        min={0.5}
        max={8}
        step={0.5}
        value={2}
        onValueChange={() => {}}
        formatValue={(value) => `${value} px`}
      />,
    );
    const input = query<HTMLInputElement>('input');
    expect(input.type).toBe('range');
    expect(query<HTMLLabelElement>('label').htmlFor).toBe(input.id);
    expect([input.min, input.max, input.step, input.value]).toEqual(['0.5', '8', '0.5', '2']);
    expect(input.getAttribute('aria-valuetext')).toBe('2 px');
    expect(query('.slider-value').textContent).toBe('2 px');
  });

  it('exposes how full the track is, clamped to the range', () => {
    const fractionOf = () =>
      query<HTMLInputElement>('input').style.getPropertyValue('--slider-fraction');
    const mounted = mount(<Slider label="Opacity" value={25} onValueChange={() => {}} />);
    expect(fractionOf()).toBe('0.25');
    mounted.rerender(<Slider label="Opacity" value={150} onValueChange={() => {}} />);
    expect(fractionOf()).toBe('1');
    mounted.rerender(<Slider label="Opacity" min={5} max={5} value={5} onValueChange={() => {}} />);
    expect(fractionOf()).toBe('0');
  });

  it('reports changes as numbers', () => {
    const onValueChange = vi.fn();
    mount(<Slider label="Opacity" value={25} onValueChange={onValueChange} />);
    changeValue(query<HTMLInputElement>('input'), '60');
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith(60);
  });

  it('keeps its name when the label is hidden', () => {
    mount(<Slider label="Zoom" isLabelHidden value={1} onValueChange={() => {}} />);
    expect(query('.slider-header').classList.contains('visually-hidden')).toBe(true);
    expect(query('label').textContent).toBe('Zoom');
  });
});
