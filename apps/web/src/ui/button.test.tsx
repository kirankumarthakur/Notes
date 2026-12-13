// @vitest-environment happy-dom
import { Plus } from 'lucide-react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button } from './button';
import { click, mount, query, unmountAll } from './test-support/mount';

afterEach(unmountAll);

describe('Button', () => {
  it('is a secondary push button by default and never a submit button by accident', () => {
    mount(<Button>Open folder</Button>);
    const button = query<HTMLButtonElement>('button');
    expect(button.type).toBe('button');
    expect(button.className).toBe('button button-secondary');
    expect(button.textContent).toBe('Open folder');
  });

  it('applies the variant, extra classes and native attributes', () => {
    mount(
      <Button variant="danger" className="extra" type="submit" disabled data-testid="delete">
        Delete
      </Button>,
    );
    const button = query<HTMLButtonElement>('button');
    expect(button.className).toBe('button button-danger extra');
    expect(button.type).toBe('submit');
    expect(button.disabled).toBe(true);
    expect(button.dataset['testid']).toBe('delete');
  });

  it('shows a decorative icon before the label', () => {
    mount(<Button icon={Plus}>New page</Button>);
    const icon = query<SVGElement>('button > svg');
    expect(icon.getAttribute('aria-hidden')).toBe('true');
    expect(icon.classList.contains('icon')).toBe(true);
    expect(query('button').firstElementChild).toBe(icon);
  });

  it('calls onClick when pressed', () => {
    const onClick = vi.fn();
    mount(<Button onClick={onClick}>Retry</Button>);
    click(query('button'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('while busy shows a spinner, ignores presses and stays focusable', () => {
    const onClick = vi.fn();
    mount(
      <Button icon={Plus} isBusy onClick={onClick}>
        Joining
      </Button>,
    );
    const button = query<HTMLButtonElement>('button');
    click(button);

    expect(onClick).not.toHaveBeenCalled();
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(button.disabled).toBe(false);
    expect(button.querySelector('.spinner')).not.toBeNull();
    expect(button.querySelector('svg')).toBeNull();
  });
});
