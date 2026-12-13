// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { Kbd } from './kbd';
import { mount, query, unmountAll } from './test-support/mount';

afterEach(unmountAll);

describe('Kbd', () => {
  it('renders one key', () => {
    mount(<Kbd>Ctrl</Kbd>);
    expect(query('kbd').textContent).toBe('Ctrl');
    expect(query('kbd').className).toBe('kbd');
  });
});
