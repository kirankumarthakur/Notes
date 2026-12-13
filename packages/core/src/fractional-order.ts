import { BASE_62_DIGITS, generateKeyBetween, generateNKeysBetween } from 'fractional-indexing';

/**
 * Order keys: strings that sort (by UTF-16 code unit, the `<` operator) into the order of the
 * things they are attached to, with room to insert between any two.
 *
 * Keys come out of a CRDT, so anything may be in them: two replicas can assign the same key, and a
 * foreign writer can store a string that is not a fractional index at all. Every function here is
 * therefore total — it returns a usable key for any input and never throws on data.
 */

/** A digit from the middle of the alphabet: appended to a key it yields a key just after it. */
const MIDDLE_DIGIT = 'V';
const SUFFIX_LENGTH = 3;
/** The lowest character the fallback will produce, so that its keys stay printable. */
const LOWEST_FALLBACK_CHAR_CODE = 0x21;

/** Compares order keys the way every reader must: by code unit, never by locale. */
export function compareOrderKeys(first: string, second: string): number {
  return first < second ? -1 : first > second ? 1 : 0;
}

/**
 * A string strictly after `lower` and, where one exists, strictly before `upper`, for keys the
 * fractional-indexing rules do not cover. `lower` may be empty (no lower bound).
 */
function fallbackOrderBetween(lower: string, upper: string | null): string {
  if (upper === null || !upper.startsWith(lower)) {
    // `lower < upper` and `upper` does not extend `lower`, so they differ inside `lower`:
    // anything that extends `lower` still sorts before `upper`.
    return lower + MIDDLE_DIGIT;
  }
  const rest = upper.slice(lower.length);
  if (rest.length > 1) {
    return lower + rest.slice(0, 1);
  }
  const charCode = rest.charCodeAt(0);
  if (charCode > LOWEST_FALLBACK_CHAR_CODE) {
    return lower + String.fromCharCode(charCode - 1) + MIDDLE_DIGIT;
  }
  // No printable string fits between the two. Sort after both; readers break ties by id.
  return upper + MIDDLE_DIGIT;
}

function isBetween(key: string, previous: string | null, next: string | null): boolean {
  return (previous === null || previous < key) && (next === null || key < next);
}

function isAscendingRunBetween(
  keys: readonly string[],
  previous: string | null,
  next: string | null,
): boolean {
  let lower = previous;
  for (const key of keys) {
    if (!isBetween(key, lower, next)) {
      return false;
    }
    lower = key;
  }
  return true;
}

/**
 * A key that sorts after `previous` and before `next`; `null` means "no neighbour on that side".
 *
 * Total: when the neighbours are tied or inverted (`previous >= next`, which concurrent edits can
 * produce) the key is generated after the greater of the two, so the new item lands after the
 * tied run rather than failing. Callers that know the item following the tied run should pass it
 * as `next` instead, to land before it.
 */
export function orderBetween(previous: string | null, next: string | null): string {
  if (previous !== null && next !== null && previous >= next) {
    return orderBetween(previous, null);
  }
  try {
    const key = generateKeyBetween(previous, next);
    // The library checks only the shape of its inputs, so a key with characters outside its
    // alphabet can yield a result that is not between them. Trust the result only if it is.
    if (isBetween(key, previous, next)) {
      return key;
    }
  } catch {
    // One of the neighbours is not a fractional index.
  }
  return fallbackOrderBetween(previous ?? '', next);
}

/**
 * `count` ascending keys between `previous` and `next`, with the same tolerance as
 * {@link orderBetween}.
 * @throws RangeError unless `count` is a non-negative integer.
 */
export function ordersBetween(
  previous: string | null,
  next: string | null,
  count: number,
): string[] {
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError(`count must be a non-negative integer, got ${count}`);
  }
  const upper = previous !== null && next !== null && previous >= next ? null : next;
  try {
    const keys = generateNKeysBetween(previous, upper, count);
    if (isAscendingRunBetween(keys, previous, upper)) {
      return keys;
    }
  } catch {
    // Not fractional indexes.
  }
  // Build the run one key at a time instead, on plain string arithmetic.
  const orders: string[] = [];
  let lower = previous;
  for (let index = 0; index < count; index += 1) {
    lower = orderBetween(lower, upper);
    orders.push(lower);
  }
  return orders;
}

function randomSuffix(random: () => number): string {
  let suffix = '';
  for (let index = 0; index < SUFFIX_LENGTH; index += 1) {
    // A fractional index may not end in the zero digit, so the last character skips it.
    const lowestDigit = index === SUFFIX_LENGTH - 1 ? 1 : 0;
    const choices = BASE_62_DIGITS.length - lowestDigit;
    const digit = lowestDigit + Math.min(choices - 1, Math.floor(random() * choices));
    suffix += BASE_62_DIGITS[digit] ?? MIDDLE_DIGIT;
  }
  return suffix;
}

/**
 * A key for appending after `maximum` (the greatest key in use, or `null` when there is none).
 *
 * The key ends in a short random suffix: two replicas that append offline start from the same
 * maximum, and without the suffix they would always assign the same key and leave the order to
 * the id tie-break. The suffix keeps the key a valid fractional index.
 *
 * @param random Source of numbers in `[0, 1)`; injectable so tests are reproducible.
 */
export function orderAfter(maximum: string | null, random: () => number = Math.random): string {
  return orderBetween(maximum, null) + randomSuffix(random);
}

/**
 * A key for inserting at `index` into a list whose keys are `orders`, ascending: the new item
 * lands after `orders[index - 1]` and before `orders[index]`.
 *
 * When the items around the insertion point are tied, no key fits between them; the new key is
 * then placed after the whole tied run and before whatever follows it, which is as close to the
 * requested position as a key can get. Appending (`index === orders.length`) uses
 * {@link orderAfter}.
 *
 * @throws RangeError unless `index` is an integer in `0…orders.length`.
 */
export function orderForInsertion(
  orders: readonly string[],
  index: number,
  random: () => number = Math.random,
): string {
  if (!Number.isInteger(index) || index < 0 || index > orders.length) {
    throw new RangeError(`Cannot insert at ${index} among ${orders.length} items`);
  }
  const previous = orders[index - 1] ?? null;
  if (index === orders.length) {
    return orderAfter(previous, random);
  }
  let nextIndex = index;
  if (previous !== null) {
    while (nextIndex < orders.length && (orders[nextIndex] ?? '') <= previous) {
      nextIndex += 1;
    }
  }
  return orderBetween(previous, orders[nextIndex] ?? null);
}
