import { describe, expect, it } from 'vitest';
import { classNames } from './class-names';

describe('classNames', () => {
  it('joins the names that are present', () => {
    expect(classNames('button', 'button-primary')).toBe('button button-primary');
  });

  it('skips false, null, undefined and empty strings', () => {
    const isActive = false as boolean;
    expect(classNames('menu', isActive && 'menu-active', null, undefined, '')).toBe('menu');
    expect(classNames()).toBe('');
  });
});
