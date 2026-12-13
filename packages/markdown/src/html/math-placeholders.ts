import type { MathSpan } from '../math/math-span';

/** A math span together with the text of its body. */
export interface MathPiece {
  readonly display: MathSpan['display'];
  /** The math between the delimiters. */
  readonly body: string;
  /** The span as written, delimiters included. */
  readonly source: string;
}

/**
 * Markdown source whose math has been swapped for inert placeholder words, so that a Markdown
 * parser neither interprets what is inside the math (`*`, `_`, `|`, `\`) nor splits it.
 */
export interface ProtectedMath {
  /** The source with a placeholder in place of each span. */
  readonly text: string;
  /** Puts the spans' original source back wherever their placeholders occur in `text`. */
  restore(text: string): string;
  /** Cuts `text` at placeholders into plain strings and the math they stand for, in order. */
  split(text: string): Array<string | MathPiece>;
}

/**
 * Replaces each span of `source` with a placeholder.
 *
 * A placeholder is a run of lowercase letters and digits: a parser treats it as a word, and it
 * survives URL normalisation, so it can be found again wherever the parser puts it — text, code,
 * link destinations, image descriptions. It starts with a random prefix that does not occur in
 * the source, so source text can neither collide with a placeholder nor forge one.
 */
export function protectMath(source: string, spans: readonly MathSpan[]): ProtectedMath {
  if (spans.length === 0) {
    return { text: source, restore: (text) => text, split: (text) => (text === '' ? [] : [text]) };
  }

  const prefix = choosePrefix(source);
  const pieces: MathPiece[] = [];
  let text = '';
  let copiedTo = 0;
  for (const span of spans) {
    text += `${source.slice(copiedTo, span.from)}${prefix}n${pieces.length}e`;
    pieces.push({
      display: span.display,
      body: source.slice(span.bodyFrom, span.bodyTo),
      source: source.slice(span.from, span.to),
    });
    copiedTo = span.to;
  }
  text += source.slice(copiedTo);

  const placeholder = new RegExp(`${prefix}n(\\d+)e`, 'g');
  return {
    text,
    restore: (input) =>
      input.replace(placeholder, (match, index: string) => pieces[Number(index)]?.source ?? match),
    split(input) {
      const parts: Array<string | MathPiece> = [];
      let from = 0;
      for (const match of input.matchAll(placeholder)) {
        const piece = pieces[Number(match[1])];
        if (piece === undefined) continue;
        if (match.index > from) parts.push(input.slice(from, match.index));
        parts.push(piece);
        from = match.index + match[0].length;
      }
      if (from < input.length) parts.push(input.slice(from));
      return parts;
    },
  };
}

function choosePrefix(source: string): string {
  for (;;) {
    const prefix = `math${Math.random().toString(36).slice(2, 12)}`;
    if (!source.includes(prefix)) return prefix;
  }
}
