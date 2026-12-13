import type { MathSpan } from './math-span';

const DOLLAR = 0x24;
const BACKSLASH = 0x5c;
const BACKTICK = 0x60;
const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;
const SPACE = 0x20;
const TAB = 0x09;
const DIGIT_ZERO = 0x30;
const DIGIT_NINE = 0x39;

const FENCE_OPENING = /^[ \t>]*(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSING = /^[ \t>]*(`{3,}|~{3,})[ \t\r]*$/;

/**
 * Finds the math in Markdown source: `$…$` (inline) and `$$…$$` (display).
 *
 * The rules, which the editor and the HTML export share so that both agree on what is math:
 *
 * 1. **Escapes.** A backslash escapes the character after it, so `\$` is a literal dollar: it
 *    neither opens nor closes math, outside math and inside it. `\\$` is an escaped backslash
 *    followed by a real delimiter.
 * 2. **Code is never math.** Lines of a fenced code block (a line that starts, after optional
 *    indentation and `>` markers, with three or more backticks or tildes, up to the matching
 *    closing fence or the end of the source) are skipped. Outside math, a run of backticks opens
 *    a code span that ends at the next run of exactly the same length; the span is skipped. A run
 *    with no matching run is literal text. Indented code blocks are not recognised.
 * 3. **Paragraph bound.** Math never crosses a blank line or a code fence.
 * 4. **Display math.** `$$` opens display math, which ends at the next unescaped `$$`. The body
 *    may span lines and must contain something other than whitespace. If no closing `$$`
 *    follows, both dollars are literal.
 * 5. **Inline math.** A single `$` opens inline math only if the next character is not a space,
 *    tab, line break or `$`. The *first* unescaped `$` after it must then close it: it has to be
 *    on the same line, the character before it must not be a space or tab, and the character
 *    after it must not be a digit. If that dollar does not qualify, the opening dollar is
 *    literal and scanning resumes just after it. This is what keeps "costs $5 and $10" and
 *    "$5-$10" as text, while `$2x + 1$` is math.
 * 6. Scanning is left to right and the first construct to open wins: a backtick inside math does
 *    not start a code span, and a dollar inside a code span does not start math.
 *
 * Spans are returned in source order and never overlap.
 */
export function scanMathSpans(source: string): MathSpan[] {
  const spans: MathSpan[] = [];
  forEachTextRegion(source, (from, to) => scanRegion(source, from, to, spans));
  return spans;
}

/**
 * Matches the math span that opens at `from`, by rules 1, 4 and 5 of {@link scanMathSpans}, for
 * callers that already know the block and code structure (an incremental Markdown parser).
 *
 * `from` must be the offset of a `$`. The span may not extend past `limit` (the end of the inline
 * content being parsed; defaults to the end of the source). Returns `null` when the dollar is
 * escaped or does not open math; a caller scanning left to right should then resume after the
 * dollar, or after both dollars when it is followed by a second one.
 */
export function matchMathSpan(
  source: string,
  from: number,
  limit: number = source.length,
): MathSpan | null {
  const end = Math.min(limit, source.length);
  if (from < 0 || from >= end || source.charCodeAt(from) !== DOLLAR) return null;
  if (isEscaped(source, from)) return null;
  return matchUnescapedMathSpan(source, from, end);
}

/**
 * Calls `visit` for each maximal run of consecutive non-blank lines outside fenced code blocks.
 * `to` excludes the final line break.
 */
function forEachTextRegion(source: string, visit: (from: number, to: number) => void): void {
  let regionFrom = -1;
  let regionTo = -1;
  let openFence: { marker: string; length: number } | null = null;
  const flush = (): void => {
    if (regionFrom >= 0) visit(regionFrom, regionTo);
    regionFrom = -1;
  };

  let lineFrom = 0;
  while (lineFrom <= source.length) {
    const newlineAt = source.indexOf('\n', lineFrom);
    const lineTo = newlineAt < 0 ? source.length : newlineAt;
    const line = source.slice(lineFrom, lineTo);

    if (openFence !== null) {
      const closing = FENCE_CLOSING.exec(line);
      const run = closing?.[1];
      if (run !== undefined && run.startsWith(openFence.marker) && run.length >= openFence.length) {
        openFence = null;
      }
    } else {
      const opening = FENCE_OPENING.exec(line);
      const run = opening?.[1];
      const info = opening?.[2] ?? '';
      // A backtick fence whose info string contains a backtick is an inline code span instead.
      if (run !== undefined && !(run.startsWith('`') && info.includes('`'))) {
        flush();
        openFence = { marker: run.charAt(0), length: run.length };
      } else if (line.trim() === '') {
        flush();
      } else {
        if (regionFrom < 0) regionFrom = lineFrom;
        regionTo = lineTo;
      }
    }

    if (newlineAt < 0) break;
    lineFrom = newlineAt + 1;
  }
  flush();
}

function scanRegion(source: string, from: number, to: number, spans: MathSpan[]): void {
  let offset = from;
  while (offset < to) {
    const code = source.charCodeAt(offset);
    if (code === BACKSLASH) {
      offset += 2;
    } else if (code === BACKTICK) {
      offset = skipCodeSpan(source, offset, to);
    } else if (code === DOLLAR) {
      const span = matchUnescapedMathSpan(source, offset, to);
      if (span !== null) {
        spans.push(span);
        offset = span.to;
      } else {
        offset += source.charCodeAt(offset + 1) === DOLLAR ? 2 : 1;
      }
    } else {
      offset += 1;
    }
  }
}

/** Returns the offset just past the code span opening at `from`, or past the unmatched run. */
function skipCodeSpan(source: string, from: number, to: number): number {
  const openingLength = backtickRunLength(source, from, to);
  let offset = from + openingLength;
  while (offset < to) {
    if (source.charCodeAt(offset) !== BACKTICK) {
      offset += 1;
      continue;
    }
    const runLength = backtickRunLength(source, offset, to);
    offset += runLength;
    if (runLength === openingLength) return offset;
  }
  return from + openingLength;
}

function backtickRunLength(source: string, from: number, to: number): number {
  let offset = from;
  while (offset < to && source.charCodeAt(offset) === BACKTICK) offset += 1;
  return offset - from;
}

function isEscaped(source: string, offset: number): boolean {
  let backslashes = 0;
  while (offset - backslashes > 0 && source.charCodeAt(offset - backslashes - 1) === BACKSLASH) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

function matchUnescapedMathSpan(source: string, from: number, end: number): MathSpan | null {
  if (from + 1 < end && source.charCodeAt(from + 1) === DOLLAR) {
    return matchDisplaySpan(source, from, end);
  }
  return matchInlineSpan(source, from, end);
}

function matchDisplaySpan(source: string, from: number, end: number): MathSpan | null {
  const bodyFrom = from + 2;
  let hasContent = false;
  let offset = bodyFrom;
  while (offset < end) {
    const code = source.charCodeAt(offset);
    if (code === BACKSLASH) {
      hasContent = true;
      offset += 2;
    } else if (code === DOLLAR && offset + 1 < end && source.charCodeAt(offset + 1) === DOLLAR) {
      if (!hasContent) return null;
      return { display: 'display', from, to: offset + 2, bodyFrom, bodyTo: offset };
    } else if (code === NEWLINE) {
      if (isBlankLineAt(source, offset + 1, end)) return null;
      offset += 1;
    } else {
      if (!isInlineSpace(code) && code !== CARRIAGE_RETURN) hasContent = true;
      offset += 1;
    }
  }
  return null;
}

/** True if the line starting at `lineFrom` holds only spaces and tabs before its line break. */
function isBlankLineAt(source: string, lineFrom: number, end: number): boolean {
  let offset = lineFrom;
  while (offset < end) {
    const code = source.charCodeAt(offset);
    if (code === NEWLINE) return true;
    if (!isInlineSpace(code) && code !== CARRIAGE_RETURN) return false;
    offset += 1;
  }
  // Running into the limit is not a blank line: the closing delimiter may simply be missing.
  return false;
}

function matchInlineSpan(source: string, from: number, end: number): MathSpan | null {
  const bodyFrom = from + 1;
  if (bodyFrom >= end) return null;
  const first = source.charCodeAt(bodyFrom);
  if (isInlineSpace(first) || isLineBreak(first) || first === DOLLAR) return null;

  let isAfterSpace = false;
  let offset = bodyFrom;
  while (offset < end) {
    const code = source.charCodeAt(offset);
    if (isLineBreak(code)) return null;
    if (code === BACKSLASH) {
      if (offset + 1 < end && isLineBreak(source.charCodeAt(offset + 1))) return null;
      // An escaped space is TeX's control space, which is content, not trailing whitespace.
      isAfterSpace = false;
      offset += 2;
    } else if (code === DOLLAR) {
      if (isAfterSpace || isDigit(source.charCodeAt(offset + 1))) return null;
      return { display: 'inline', from, to: offset + 1, bodyFrom, bodyTo: offset };
    } else {
      isAfterSpace = isInlineSpace(code);
      offset += 1;
    }
  }
  return null;
}

function isInlineSpace(code: number): boolean {
  return code === SPACE || code === TAB;
}

function isLineBreak(code: number): boolean {
  return code === NEWLINE || code === CARRIAGE_RETURN;
}

function isDigit(code: number): boolean {
  return code >= DIGIT_ZERO && code <= DIGIT_NINE;
}
