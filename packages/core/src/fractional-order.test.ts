import { describe, expect, it } from 'vitest';
import {
  compareOrderKeys,
  orderAfter,
  orderBetween,
  orderForInsertion,
  ordersBetween,
} from './fractional-order';
import { createSeededRandom } from './testing/seeded-random';

describe('orderBetween', () => {
  it('generates keys strictly between valid neighbours', () => {
    const first = orderBetween(null, null);
    const after = orderBetween(first, null);
    const before = orderBetween(null, first);
    const middle = orderBetween(first, after);
    expect(before < first).toBe(true);
    expect(first < middle).toBe(true);
    expect(middle < after).toBe(true);
  });

  it('generates a key after the tied run when the neighbours are tied', () => {
    const key = orderBetween('a1', 'a1');
    expect(key > 'a1').toBe(true);
  });

  it('generates a key after the greater neighbour when they are inverted', () => {
    const key = orderBetween('a5', 'a2');
    expect(key > 'a5').toBe(true);
  });

  it('never throws on keys that are not fractional indexes', () => {
    expect(orderBetween('', null) > '').toBe(true);
    expect(orderBetween('not a key!', null) > 'not a key!').toBe(true);
    expect(orderBetween('a0', 'a00') > 'a0').toBe(true);

    const between = orderBetween('zzz~', 'zzz~~');
    expect(between > 'zzz~').toBe(true);

    const beforeGarbage = orderBetween(null, '~~');
    expect(beforeGarbage.length).toBeGreaterThan(0);
    expect(beforeGarbage < '~~').toBe(true);

    const insideGarbage = orderBetween('~a', '~b');
    expect(insideGarbage > '~a').toBe(true);
    expect(insideGarbage < '~b').toBe(true);

    const extended = orderBetween('~a', '~a5');
    expect(extended > '~a').toBe(true);
    expect(extended < '~a5').toBe(true);
  });

  it('is total over arbitrary strings and always sorts after the previous key', () => {
    const random = createSeededRandom(0x5eed);
    const alphabet = ['', 'a', 'Z', '0', 'z', '~', ' ', 'a0', 'V', '\u0000', 'é', 'b00'];
    const randomKey = (): string | null => {
      if (random.chance(0.15)) {
        return null;
      }
      let key = '';
      for (let length = random.integer(4); length > 0; length -= 1) {
        key += random.pick(alphabet);
      }
      return key;
    };
    for (let round = 0; round < 3000; round += 1) {
      const previous = randomKey();
      const next = randomKey();
      const key = orderBetween(previous, next);
      expect(key.length).toBeGreaterThan(0);
      if (previous !== null) {
        expect(key > previous).toBe(true);
      }
    }
  });

  it('keeps a long run of insertions at one place strictly ordered', () => {
    const random = createSeededRandom(7);
    const keys = [orderBetween(null, null)];
    for (let round = 0; round < 500; round += 1) {
      const index = random.integer(keys.length + 1);
      const key = orderBetween(keys[index - 1] ?? null, keys[index] ?? null);
      keys.splice(index, 0, key);
    }
    const sorted = [...keys].sort(compareOrderKeys);
    expect(keys).toEqual(sorted);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe('ordersBetween', () => {
  it('returns the requested number of ascending keys inside the gap', () => {
    const keys = ordersBetween('a0', 'a1', 5);
    expect(keys).toHaveLength(5);
    expect([...keys].sort(compareOrderKeys)).toEqual(keys);
    expect((keys[0] ?? '') > 'a0').toBe(true);
    expect((keys[4] ?? '') < 'a1').toBe(true);
  });

  it('tolerates tied neighbours and keys that are not fractional indexes', () => {
    const tied = ordersBetween('a1', 'a1', 3);
    expect(tied.every((key) => key > 'a1')).toBe(true);
    expect([...tied].sort(compareOrderKeys)).toEqual(tied);

    const garbage = ordersBetween('~x', null, 3);
    expect(garbage.every((key) => key > '~x')).toBe(true);
    expect(new Set(garbage).size).toBe(3);
    expect([...garbage].sort(compareOrderKeys)).toEqual(garbage);
  });

  it('returns nothing for a count of zero and rejects a bad count', () => {
    expect(ordersBetween(null, null, 0)).toEqual([]);
    expect(() => ordersBetween(null, null, -1)).toThrow(RangeError);
    expect(() => ordersBetween(null, null, 1.5)).toThrow(RangeError);
  });
});

describe('orderAfter', () => {
  it('appends after the maximum and stays a valid neighbour for later keys', () => {
    const random = createSeededRandom(42);
    let maximum: string | null = null;
    const keys: string[] = [];
    for (let round = 0; round < 200; round += 1) {
      const key = orderAfter(maximum, () => random.next());
      if (maximum !== null) {
        expect(key > maximum).toBe(true);
      }
      keys.push(key);
      maximum = key;
    }
    // Keys stay short however many are appended.
    expect(Math.max(...keys.map((key) => key.length))).toBeLessThanOrEqual(8);
    // A suffixed key is still a fractional index: inserting between two of them works.
    const middle = orderBetween(keys[10] ?? null, keys[11] ?? null);
    expect(middle > (keys[10] ?? '')).toBe(true);
    expect(middle < (keys[11] ?? '')).toBe(true);
  });

  it('rarely ties when two replicas append after the same maximum', () => {
    const firstRandom = createSeededRandom(1);
    const secondRandom = createSeededRandom(2);
    let ties = 0;
    for (let round = 0; round < 500; round += 1) {
      const first = orderAfter('a5', () => firstRandom.next());
      const second = orderAfter('a5', () => secondRandom.next());
      ties += first === second ? 1 : 0;
    }
    expect(ties).toBeLessThanOrEqual(1);
  });

  it('copes with the extremes of the random source and a maximum that is not a key', () => {
    expect(orderAfter(null, () => 0) > 'a0').toBe(true);
    expect(orderAfter(null, () => 0).endsWith('0')).toBe(false);
    expect(orderAfter(null, () => 0.999999999)).toMatch(/zzz$/);
    expect(orderAfter('~~', () => 0.5) > '~~').toBe(true);
  });
});

describe('orderForInsertion', () => {
  const insert = (orders: readonly string[], index: number): string[] => {
    const key = orderForInsertion(orders, index, () => 0.5);
    return [...orders, key].sort(compareOrderKeys);
  };

  it('inserts at the start, in the middle and at the end', () => {
    const orders = ['a1', 'a2', 'a3'];
    for (let index = 0; index <= orders.length; index += 1) {
      const key = orderForInsertion(orders, index, () => 0.5);
      expect(insert(orders, index).indexOf(key)).toBe(index);
    }
    expect(orderForInsertion([], 0, () => 0.5).length).toBeGreaterThan(0);
  });

  it('lands after the tied run, and before what follows it', () => {
    const orders = ['a1', 'a2', 'a2', 'a2', 'a3'];
    // Asked to go between the tied items: the nearest place a key can express.
    const key = orderForInsertion(orders, 2, () => 0.5);
    expect(key > 'a2').toBe(true);
    expect(key < 'a3').toBe(true);

    const atEndOfRun = orderForInsertion(['a2', 'a2'], 1, () => 0.5);
    expect(atEndOfRun > 'a2').toBe(true);
  });

  it('still inserts before the first item when later items are tied', () => {
    const key = orderForInsertion(['a2', 'a2'], 0, () => 0.5);
    expect(key < 'a2').toBe(true);
  });

  it('rejects an index outside the list', () => {
    expect(() => orderForInsertion(['a1'], 2)).toThrow(RangeError);
    expect(() => orderForInsertion(['a1'], -1)).toThrow(RangeError);
    expect(() => orderForInsertion(['a1'], 0.5)).toThrow(RangeError);
  });
});
