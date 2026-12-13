/**
 * A small deterministic pseudo-random generator (mulberry32) for randomised tests, so that a
 * failure reproduces from its seed. Not for production use: ids come from the Web Crypto API.
 */
export interface SeededRandom {
  /** A number in `[0, 1)`. */
  next(): number;
  /** An integer in `[0, exclusiveMax)`. */
  integer(exclusiveMax: number): number;
  /** A number in `[min, max)`. */
  between(min: number, max: number): number;
  /** True with the given probability. */
  chance(probability: number): boolean;
  /** One element of a non-empty list. */
  pick<Value>(values: readonly Value[]): Value;
}

export function createSeededRandom(seed: number): SeededRandom {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const integer = (exclusiveMax: number): number => Math.floor(next() * exclusiveMax);
  return {
    next,
    integer,
    between: (min, max) => min + next() * (max - min),
    chance: (probability) => next() < probability,
    pick<Value>(values: readonly Value[]): Value {
      const value = values[integer(values.length)];
      if (value === undefined) {
        throw new RangeError('Cannot pick from an empty list');
      }
      return value;
    },
  };
}
