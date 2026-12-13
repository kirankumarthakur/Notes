import type { Ref, RefCallback } from 'react';

/**
 * One ref callback that keeps several refs pointing at the same element — a component's own ref
 * and the one its caller passed, typically.
 */
export function mergeRefs<T>(...refs: readonly (Ref<T> | undefined)[]): RefCallback<T> {
  return (element) => {
    const cleanups = refs.map((ref) => {
      if (ref === undefined || ref === null) {
        return undefined;
      }
      if (typeof ref === 'function') {
        const cleanup = ref(element);
        return typeof cleanup === 'function' ? cleanup : () => void ref(null);
      }
      ref.current = element;
      return () => {
        ref.current = null;
      };
    });
    return () => {
      for (const cleanup of cleanups) {
        cleanup?.();
      }
    };
  };
}
