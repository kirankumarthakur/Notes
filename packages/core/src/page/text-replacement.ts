/** One contiguous edit: delete `deleteCount` UTF-16 code units at `index`, then insert there. */
export interface TextReplacement {
  readonly index: number;
  readonly deleteCount: number;
  readonly insertedText: string;
}

function isHighSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xd800 && codeUnit <= 0xdbff;
}

function isLowSurrogate(codeUnit: number): boolean {
  return codeUnit >= 0xdc00 && codeUnit <= 0xdfff;
}

/**
 * The smallest single edit that turns `before` into `after`, or `null` when they are equal.
 *
 * Replacing a text block's body wholesale would delete every character and re-insert it, which
 * discards whatever another replica typed concurrently. Keeping the common prefix and suffix
 * confines the edit to what actually changed. The edit never splits a surrogate pair, because the
 * CRDT would replace each orphaned half with U+FFFD.
 */
export function textReplacement(before: string, after: string): TextReplacement | null {
  if (before === after) {
    return null;
  }
  const shorterLength = Math.min(before.length, after.length);
  let prefixLength = 0;
  while (
    prefixLength < shorterLength &&
    before.charCodeAt(prefixLength) === after.charCodeAt(prefixLength)
  ) {
    prefixLength += 1;
  }
  if (prefixLength > 0 && isHighSurrogate(before.charCodeAt(prefixLength - 1))) {
    prefixLength -= 1;
  }

  let suffixLength = 0;
  while (
    suffixLength < shorterLength - prefixLength &&
    before.charCodeAt(before.length - 1 - suffixLength) ===
      after.charCodeAt(after.length - 1 - suffixLength)
  ) {
    suffixLength += 1;
  }
  if (suffixLength > 0 && isLowSurrogate(before.charCodeAt(before.length - suffixLength))) {
    suffixLength -= 1;
  }

  return {
    index: prefixLength,
    deleteCount: before.length - prefixLength - suffixLength,
    insertedText: after.slice(prefixLength, after.length - suffixLength),
  };
}
