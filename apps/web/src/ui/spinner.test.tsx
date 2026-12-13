// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Spinner } from './spinner';
import { mount, query, unmountAll } from './test-support/mount';

afterEach(unmountAll);

describe('Spinner', () => {
  it('is a status with a name when labelled', () => {
    mount(<Spinner label="Syncing" size="lg" />);
    const spinner = query('.spinner');
    expect(spinner.getAttribute('role')).toBe('status');
    expect(spinner.textContent).toBe('Syncing');
    expect(spinner.classList.contains('spinner-lg')).toBe(true);
  });

  it('is hidden from assistive technology when it only decorates', () => {
    mount(<Spinner />);
    const spinner = query('.spinner');
    expect(spinner.getAttribute('aria-hidden')).toBe('true');
    expect(spinner.hasAttribute('role')).toBe(false);
  });
});
