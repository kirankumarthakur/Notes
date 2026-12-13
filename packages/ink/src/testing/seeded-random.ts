/**
 * A small deterministic pseudo-random generator (mulberry32) for randomised tests, so that a
 * failure reproduces from its seed. Test support only; it is not part of the package's API.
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
  /** A normally distributed number with mean 0 and the given standard deviation. */
  gaussian(standardDeviation: number): number;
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
  return {
    next,
    integer: (exclusiveMax) => Math.floor(next() * exclusiveMax),
    between: (min, max) => min + next() * (max - min),
    chance: (probability) => next() < probability,
    gaussian: (standardDeviation) => {
      // Box–Muller; `1 - next()` keeps the logarithm's argument away from zero.
      const radius = Math.sqrt(-2 * Math.log(1 - next()));
      return standardDeviation * radius * Math.cos(2 * Math.PI * next());
    },
  };
}
