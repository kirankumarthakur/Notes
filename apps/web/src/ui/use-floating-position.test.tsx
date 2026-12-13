// @vitest-environment happy-dom
import { useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mount, query, unmountAll, update } from './test-support/mount';
import { anchorElement, useFloatingPosition } from './use-floating-position';
import type { FloatingAnchor, FloatingPositionOptions } from './use-floating-position';

// happy-dom does no layout: every measured size is 0, including the viewport's, which would pin
// everything to the margin. Giving the viewport a size is enough to check that the hook measures,
// places and follows; real geometry is covered by placement.test.ts and the Playwright suite.
beforeEach(() => {
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(1000);
  vi.spyOn(document.documentElement, 'clientHeight', 'get').mockReturnValue(800);
});

afterEach(() => {
  unmountAll();
  vi.restoreAllMocks();
});

function Floating({
  anchor,
  options,
}: {
  anchor: FloatingAnchor;
  options?: FloatingPositionOptions;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  useFloatingPosition(ref, anchor, options);
  return <div ref={ref} id="floating" />;
}

describe('useFloatingPosition', () => {
  it('writes the position and the side used onto the element', () => {
    mount(<Floating anchor={{ left: 100, top: 40, width: 20, height: 10 }} />);
    const floating = query('#floating');
    expect(floating.style.left).toBe('100px');
    expect(floating.style.top).toBe('56px'); // below the anchor, 6 px away
    expect(floating.dataset['side']).toBe('bottom');
    expect(floating.style.maxHeight).toMatch(/px$/);
  });

  it('honours side, alignment and offset', () => {
    mount(
      <Floating
        anchor={{ left: 100, top: 200, width: 20, height: 10 }}
        options={{ side: 'top', alignment: 'end', offsetPx: 10 }}
      />,
    );
    const floating = query('#floating');
    expect(floating.style.left).toBe('120px');
    expect(floating.style.top).toBe('190px');
    expect(floating.dataset['side']).toBe('top');
  });

  it('follows the anchor when it changes and when the window resizes', () => {
    const anchor = { left: 100, top: 40, width: 0, height: 0 };
    const mounted = mount(<Floating anchor={anchor} />);
    mounted.rerender(<Floating anchor={{ ...anchor, left: 300 }} />);
    expect(query('#floating').style.left).toBe('300px');

    // An element anchor is measured again on every update.
    const element = document.createElement('button');
    let left = 50;
    element.getBoundingClientRect = () => new DOMRect(left, 20, 10, 10);
    mounted.rerender(<Floating anchor={{ current: element }} />);
    expect(query('#floating').style.left).toBe('50px');
    left = 80;
    update(() => window.dispatchEvent(new Event('resize')));
    expect(query('#floating').style.left).toBe('80px');
  });

  it('leaves the element alone while an element anchor is not mounted', () => {
    mount(<Floating anchor={{ current: null }} />);
    expect(query('#floating').style.left).toBe('');
  });
});

describe('anchorElement', () => {
  it('is the element of a ref anchor and null for a rectangle', () => {
    const element = document.createElement('button');
    expect(anchorElement({ current: element })).toBe(element);
    expect(anchorElement({ current: null })).toBeNull();
    expect(anchorElement({ left: 0, top: 0, width: 0, height: 0 })).toBeNull();
  });
});
