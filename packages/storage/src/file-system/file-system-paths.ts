import type { ByteRange } from './notebook-file-system';
import { isHiddenFileName } from './notebook-file-system';

/** True when any segment of `path` is a dot-name or ends in `.tmp`: never listed by an adapter. */
export function isHiddenPath(path: string): boolean {
  return path.split('/').some(isHiddenFileName);
}

/**
 * The directory an adapter has to walk to answer `list(prefix)`: everything up to the last `/`.
 * A prefix is a string prefix, not a directory, so `pages/ab` also matches `pages/abc/x`.
 */
export function directoryOfPrefix(prefix: string): string {
  const separatorIndex = prefix.lastIndexOf('/');
  return separatorIndex === -1 ? '' : prefix.slice(0, separatorIndex);
}

/** The half-open byte interval `[start, end)` a range selects from a file of `size` bytes. */
export interface ResolvedRange {
  readonly start: number;
  readonly end: number;
}

/**
 * Validates a caller's range before any I/O happens.
 * @throws RangeError when an offset or length is negative or not an integer
 */
export function assertValidRange(range: ByteRange | undefined): void {
  const offset = range?.offset ?? 0;
  const length = range?.length ?? 0;
  if (!Number.isSafeInteger(offset) || offset < 0) {
    throw new RangeError(`Range offset must be a non-negative integer, got ${offset}`);
  }
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new RangeError(`Range length must be a non-negative integer, got ${length}`);
  }
}

/** Clamps a validated range to a file of `size` bytes. */
export function resolveRange(range: ByteRange | undefined, size: number): ResolvedRange {
  const start = Math.min(range?.offset ?? 0, size);
  const length = range?.length;
  const end = length === undefined ? size : Math.min(size, start + length);
  return { start, end };
}

/**
 * Validates `expectedSize` for a compare-and-append.
 * @throws RangeError
 */
export function assertValidExpectedSize(expectedSize: number | undefined): void {
  if (expectedSize !== undefined && (!Number.isSafeInteger(expectedSize) || expectedSize < 0)) {
    throw new RangeError(`expectedSize must be a non-negative integer, got ${expectedSize}`);
  }
}

/** Joins byte arrays into one newly allocated array. */
export function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let totalLength = 0;
  for (const part of parts) {
    totalLength += part.length;
  }
  const joined = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}
