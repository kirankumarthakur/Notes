// @vitest-environment happy-dom
import { Search } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Select } from './select';
import { changeValue, mount, query, unmountAll } from './test-support/mount';
import { TextArea } from './text-area';
import { TextField } from './text-field';

afterEach(unmountAll);

describe('TextField', () => {
  it('ties the label to the input', () => {
    mount(<TextField label="Notebook name" defaultValue="Algebra" />);
    const input = query<HTMLInputElement>('input');
    const label = query<HTMLLabelElement>('label');
    expect(label.textContent).toBe('Notebook name');
    expect(label.htmlFor).toBe(input.id);
    expect(input.type).toBe('text');
    expect(input.hasAttribute('aria-describedby')).toBe(false);
    expect(input.hasAttribute('aria-invalid')).toBe(false);
  });

  it('describes the input by its hint and its error, and marks it invalid', () => {
    mount(<TextField label="Server URL" hint="Starts with https://" error="Not an address" />);
    const input = query<HTMLInputElement>('input');
    const describedBy = input.getAttribute('aria-describedby')?.split(' ') ?? [];
    expect(describedBy.map((id) => document.getElementById(id)?.textContent)).toEqual([
      'Starts with https://',
      'Not an address',
    ]);
    expect(input.getAttribute('aria-invalid')).toBe('true');
  });

  it('reports edits as values and still calls onChange', () => {
    const onValueChange = vi.fn();
    const onChange = vi.fn();
    mount(<TextField label="Name" value="a" onValueChange={onValueChange} onChange={onChange} />);
    changeValue(query<HTMLInputElement>('input'), 'ab');
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('ab');
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it('can hide its label visually and show a leading icon', () => {
    mount(
      <TextField label="Search" isLabelHidden leadingIcon={Search} type="search" id="search" />,
    );
    expect(query('label').classList.contains('visually-hidden')).toBe(true);
    expect(query('label').getAttribute('for')).toBe('search');
    expect(query('.field-control > svg.text-field-icon')).not.toBeNull();
    expect(query<HTMLInputElement>('input').type).toBe('search');
  });
});

describe('TextArea', () => {
  it('is labelled, described and reports edits', () => {
    const onValueChange = vi.fn();
    mount(
      <TextArea
        label="LaTeX macros"
        hint="One per line"
        isMonospace
        value=""
        onValueChange={onValueChange}
      />,
    );
    const textArea = query<HTMLTextAreaElement>('textarea');
    expect(query<HTMLLabelElement>('label').htmlFor).toBe(textArea.id);
    expect(
      document.getElementById(textArea.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe('One per line');
    expect(textArea.classList.contains('text-area-input-mono')).toBe(true);
    expect(textArea.getAttribute('spellcheck')).toBe('false');

    changeValue(textArea, '\\R');
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('\\R');
  });
});

describe('Select', () => {
  it('is a labelled native select that reports the chosen value', () => {
    const onValueChange = vi.fn();
    mount(
      <Select label="Default paper" value="ruled" onValueChange={onValueChange} error="Pick one">
        <option value="plain">Plain</option>
        <option value="ruled">Ruled</option>
      </Select>,
    );
    const select = query<HTMLSelectElement>('select');
    expect(query<HTMLLabelElement>('label').htmlFor).toBe(select.id);
    expect(select.value).toBe('ruled');
    expect(select.getAttribute('aria-invalid')).toBe('true');

    changeValue(select, 'plain');
    expect(onValueChange).toHaveBeenCalledExactlyOnceWith('plain');
  });
});
