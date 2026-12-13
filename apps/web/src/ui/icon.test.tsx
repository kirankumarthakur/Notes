// @vitest-environment happy-dom
import { Trash2 } from 'lucide-react';
import { afterEach, describe, expect, it } from 'vitest';
import { Icon } from './icon';
import { mount, queryAll, unmountAll } from './test-support/mount';

afterEach(unmountAll);

describe('Icon', () => {
  it('is decorative and sized by class', () => {
    mount(
      <>
        <Icon icon={Trash2} />
        <Icon icon={Trash2} size="lg" className="extra" />
      </>,
    );
    const [small, large] = queryAll<SVGElement>('svg');
    expect(small?.getAttribute('aria-hidden')).toBe('true');
    expect(small?.getAttribute('class')).toContain('icon');
    expect(small?.getAttribute('class')).not.toContain('icon-lg');
    expect(large?.getAttribute('class')).toContain('icon-lg');
    expect(large?.getAttribute('class')).toContain('extra');
  });
});
