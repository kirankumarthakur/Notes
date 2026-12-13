import { describe, expect, it } from 'vitest';
import { notifyListeners } from './notify-listeners';

describe('notifyListeners', () => {
  it('calls every listener with the value', () => {
    const seen: string[] = [];
    notifyListeners(
      [(value: string) => seen.push(`a:${value}`), (value: string) => seen.push(`b:${value}`)],
      'x',
    );
    expect(seen).toEqual(['a:x', 'b:x']);
  });

  it('still calls the others when one throws, then rethrows the first error', () => {
    const seen: number[] = [];
    const listeners = [
      (value: number) => seen.push(value),
      () => {
        throw new Error('first');
      },
      () => {
        throw new Error('second');
      },
      (value: number) => seen.push(value * 2),
    ];
    expect(() => notifyListeners(listeners, 21)).toThrow('first');
    expect(seen).toEqual([21, 42]);
  });

  it('is not disturbed by listeners that unsubscribe or subscribe while being called', () => {
    const listeners = new Set<(value: number) => void>();
    const seen: string[] = [];
    const late = (): void => {
      seen.push('late');
    };
    const first = (): void => {
      seen.push('first');
      listeners.delete(second);
      listeners.add(late);
    };
    const second = (): void => {
      seen.push('second');
    };
    listeners.add(first);
    listeners.add(second);
    notifyListeners(listeners, 0);
    expect(seen).toEqual(['first', 'second']);
    notifyListeners(listeners, 0);
    expect(seen).toEqual(['first', 'second', 'first', 'late']);
  });
});
