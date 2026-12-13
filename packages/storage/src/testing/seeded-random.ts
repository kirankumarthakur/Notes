/** A small deterministic random source, so a failing randomised test can be replayed by seed. */
export interface SeededRandom {
  /** A float in `[0, 1)`. */
  next(): number;
  /** An integer in `[0, maxExclusive)`. */
  integer(maxExclusive: number): number;
  /** True with the given probability. */
  chance(probability: number): boolean;
  bytes(length: number): Uint8Array;
  /** @throws RangeError when `items` is empty */
  pick<Item>(items: readonly Item[]): Item;
  /** A new array with the items in random order. */
  shuffle<Item>(items: readonly Item[]): Item[];
}

/** Creates a mulberry32 generator: 32 bits of state, good enough to drive test scenarios. */
export function createSeededRandom(seed: number): SeededRandom {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
  const integer = (maxExclusive: number): number => Math.floor(next() * maxExclusive);
  return {
    next,
    integer,
    chance: (probability) => next() < probability,
    bytes: (length) => Uint8Array.from({ length }, () => integer(256)),
    pick: (items) => {
      const item = items[integer(items.length)];
      if (item === undefined) {
        throw new RangeError('Cannot pick from an empty list');
      }
      return item;
    },
    shuffle: (items) => {
      const shuffled = [...items];
      for (let index = shuffled.length - 1; index > 0; index -= 1) {
        const other = integer(index + 1);
        const held = shuffled[index] as (typeof shuffled)[number];
        shuffled[index] = shuffled[other] as (typeof shuffled)[number];
        shuffled[other] = held;
      }
      return shuffled;
    },
  };
}
