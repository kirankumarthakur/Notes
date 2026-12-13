import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { mergeRefs } from './merge-refs';

describe('mergeRefs', () => {
  it('sets object refs and calls function refs with the element', () => {
    const objectRef = createRef<{ id: number }>();
    const functionRef = vi.fn();
    const element = { id: 1 };

    const cleanup = mergeRefs(objectRef, functionRef, undefined, null)(element);

    expect(objectRef.current).toBe(element);
    expect(functionRef).toHaveBeenCalledExactlyOnceWith(element);
    expect(typeof cleanup).toBe('function');
  });

  it('clears every ref on cleanup, using a function ref’s own cleanup when it returns one', () => {
    const objectRef = createRef<{ id: number }>();
    const plainRef = vi.fn();
    const ownCleanup = vi.fn();
    const cleaningRef = vi.fn(() => ownCleanup);

    const cleanup = mergeRefs(objectRef, plainRef, cleaningRef)({ id: 1 });
    if (typeof cleanup === 'function') {
      cleanup();
    }

    expect(objectRef.current).toBeNull();
    expect(plainRef).toHaveBeenLastCalledWith(null);
    expect(ownCleanup).toHaveBeenCalledTimes(1);
    expect(cleaningRef).toHaveBeenCalledTimes(1);
  });
});
