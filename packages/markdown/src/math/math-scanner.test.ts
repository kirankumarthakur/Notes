import { describe, expect, it } from 'vitest';
import { createSeededRandom } from '../testing/seeded-random';
import { matchMathSpan, scanMathSpans } from './math-scanner';
import type { MathSpan } from './math-span';

/** The scanned spans as `[kind, body]` pairs, after checking each span's offsets are coherent. */
function scan(source: string): Array<[MathSpan['display'], string]> {
  const spans = scanMathSpans(source);
  let previousTo = 0;
  for (const span of spans) {
    const delimiter = span.display === 'display' ? '$$' : '$';
    expect(span.from).toBeGreaterThanOrEqual(previousTo);
    expect(source.slice(span.from, span.bodyFrom)).toBe(delimiter);
    expect(source.slice(span.bodyTo, span.to)).toBe(delimiter);
    expect(span.bodyTo).toBeGreaterThan(span.bodyFrom);
    previousTo = span.to;
  }
  return spans.map((span) => [span.display, source.slice(span.bodyFrom, span.bodyTo)]);
}

describe('scanMathSpans', () => {
  it('finds inline math with exact offsets', () => {
    const source = 'Let $x^2$ be.';
    expect(scanMathSpans(source)).toEqual([
      { display: 'inline', from: 4, to: 9, bodyFrom: 5, bodyTo: 8 },
    ]);
  });

  it('finds display math with exact offsets, across lines', () => {
    const source = 'a\n$$\n\\int_0^1 x\n$$\nb';
    expect(scanMathSpans(source)).toEqual([
      { display: 'display', from: 2, to: 18, bodyFrom: 4, bodyTo: 16 },
    ]);
  });

  it('counts offsets in UTF-16 code units', () => {
    const source = '😀 $a$';
    expect(scanMathSpans(source)).toEqual([
      { display: 'inline', from: 3, to: 6, bodyFrom: 4, bodyTo: 5 },
    ]);
  });

  it('finds several spans on one line', () => {
    expect(scan('$a$ and $b$, then $$c$$ and $d$')).toEqual([
      ['inline', 'a'],
      ['inline', 'b'],
      ['display', 'c'],
      ['inline', 'd'],
    ]);
  });

  it('does not treat prices as math', () => {
    expect(scan('costs $5 and $10')).toEqual([]);
    expect(scan('between $5-$10 a day')).toEqual([]);
    expect(scan('It is $5.')).toEqual([]);
    expect(scan('$5 and $10 and $15')).toEqual([]);
    expect(scan('US$ and A$ are currencies')).toEqual([]);
  });

  it('still finds math that starts with a digit', () => {
    expect(scan('so $2x + 1$ holds')).toEqual([['inline', '2x + 1']]);
  });

  it('requires the opening dollar to touch the body and the closing one too', () => {
    expect(scan('a $ x$ b')).toEqual([]);
    expect(scan('a $x $ b')).toEqual([]);
    expect(scan('a $x$ b')).toEqual([['inline', 'x']]);
  });

  it('lets the first following dollar decide, then resumes after the failed opener', () => {
    // `$5 ` fails because the next dollar follows a space; that dollar then opens `$x$`.
    expect(scan('pay $5 or $x$')).toEqual([['inline', 'x']]);
    // The closing candidate is followed by a digit, so neither dollar pairs up.
    expect(scan('$a$1')).toEqual([]);
  });

  it('keeps inline math on one line', () => {
    expect(scan('$a\nb$')).toEqual([]);
    expect(scan('$a\\\nb$')).toEqual([]);
    expect(scan('$a$\n$b$')).toEqual([
      ['inline', 'a'],
      ['inline', 'b'],
    ]);
  });

  it('honours backslash-escaped dollars', () => {
    expect(scan('\\$x$')).toEqual([]);
    expect(scan('\\$5 and \\$10')).toEqual([]);
    expect(scan('$a\\$b$')).toEqual([['inline', 'a\\$b']]);
    expect(scan('$$a\\$$b$$')).toEqual([['display', 'a\\$$b']]);
  });

  it('treats an escaped backslash before a dollar as a real delimiter', () => {
    expect(scan('\\\\$x$')).toEqual([['inline', 'x']]);
    expect(scan('$x\\\\$ y')).toEqual([['inline', 'x\\\\']]);
  });

  it('accepts a control space before the closing dollar', () => {
    expect(scan('$a\\ $')).toEqual([['inline', 'a\\ ']]);
  });

  it('finds nothing inside code spans', () => {
    expect(scan('`$x$` and ``a ` $y$ ``')).toEqual([]);
    expect(scan('`code` $x$ `more`')).toEqual([['inline', 'x']]);
  });

  it('treats an unmatched backtick run as text', () => {
    expect(scan('a ` b $x$')).toEqual([['inline', 'x']]);
    expect(scan('a `` b ` $x$')).toEqual([['inline', 'x']]);
  });

  it('does not let an escaped backtick open a code span', () => {
    expect(scan('\\`$x$`')).toEqual([['inline', 'x']]);
  });

  it('lets the first construct to open win', () => {
    expect(scan('$a `b$ c`')).toEqual([['inline', 'a `b']]);
    expect(scan('`a $b` c$')).toEqual([]);
  });

  it('finds nothing inside fenced code', () => {
    expect(scan('```\n$x$\n```\n$y$')).toEqual([['inline', 'y']]);
    expect(scan('~~~python\ncost = "$5 and $x$"\n~~~~\nafter $z$')).toEqual([['inline', 'z']]);
    expect(scan('  > ```js\n  > $x$\n  > ```\n')).toEqual([]);
  });

  it('keeps a fence open to the end of the source', () => {
    expect(scan('$a$\n```\n$x$\n\n$$y$$')).toEqual([['inline', 'a']]);
  });

  it('needs a closing fence at least as long as the opening one, of the same character', () => {
    expect(scan('````\n```\n$x$\n~~~~\n$y$\n````\n$z$')).toEqual([['inline', 'z']]);
  });

  it('reads a backtick "fence" with backticks in its info string as a code span', () => {
    expect(scan('```$x$``` then $y$')).toEqual([['inline', 'y']]);
  });

  it('does not let display math cross a blank line or a fence', () => {
    expect(scan('$$a\n\nb$$')).toEqual([]);
    expect(scan('$$a\n \t\nb$$')).toEqual([]);
    expect(scan('$$a\n```\ncode\n```\nb$$')).toEqual([]);
  });

  it('rejects empty display math and leaves both dollars literal', () => {
    expect(scan('$$$$')).toEqual([]);
    expect(scan('$$ \n $$')).toEqual([]);
    expect(scan('$$x$ y')).toEqual([]);
  });

  it('allows single dollars inside display math', () => {
    expect(scan('$$\\text{if $x$} y$$')).toEqual([['display', '\\text{if $x$} y']]);
  });

  it('handles CRLF line endings', () => {
    expect(scan('$a$\r\n$$\r\nb\r\n$$\r\n')).toEqual([
      ['inline', 'a'],
      ['display', '\r\nb\r\n'],
    ]);
    expect(scan('$$a\r\n\r\nb$$')).toEqual([]);
  });

  it('copes with degenerate input', () => {
    expect(scan('')).toEqual([]);
    expect(scan('$')).toEqual([]);
    expect(scan('$$')).toEqual([]);
    expect(scan('\\')).toEqual([]);
    expect(scan('$\\')).toEqual([]);
    expect(scan('`')).toEqual([]);
  });

  it('finds exactly the math that was planted, in random documents', () => {
    const inlineBodies = ['x', 'a+b', '\\frac{1}{2}', 'x_1^2', 'a\\$b', '2x', '\\alpha \\beta'];
    const displayBodies = ['x', '\\sum_{i=1}^n i', 'a\n= b', ' \\int f ', '\\text{$u$}'];
    const fillers = [
      'plain words',
      'costs $5 and $10',
      'a price of \\$7',
      '`code $x$ here`',
      '``double ` tick $y$``',
      '*emphasis* and _more_',
      'an escaped \\` tick',
      '100% sure',
    ];
    const fences = ['```\n$not$ math\n$$nor$$ this\n```', '~~~js\nconst a = "$b$";\n~~~'];

    for (let seed = 1; seed <= 300; seed += 1) {
      const random = createSeededRandom(seed);
      const expected: Array<[MathSpan['display'], string]> = [];
      const paragraphs: string[] = [];
      const paragraphCount = 1 + random.integer(5);
      for (let paragraph = 0; paragraph < paragraphCount; paragraph += 1) {
        if (random.next() < 0.2) {
          paragraphs.push(random.pick(fences));
          continue;
        }
        const pieces: string[] = [];
        const pieceCount = 1 + random.integer(5);
        for (let piece = 0; piece < pieceCount; piece += 1) {
          const roll = random.next();
          if (roll < 0.35) {
            const body = random.pick(inlineBodies);
            expected.push(['inline', body]);
            pieces.push(`$${body}$`);
          } else if (roll < 0.5) {
            const body = random.pick(displayBodies);
            expected.push(['display', body]);
            pieces.push(`$$${body}$$`);
          } else {
            pieces.push(random.pick(fillers));
          }
        }
        // Pieces are joined by words and a line break so that a closing dollar is never followed
        // by a digit and a filler's unmatched dollar cannot pair with a neighbour's.
        paragraphs.push(pieces.join(random.next() < 0.5 ? ' and\n' : ',\n'));
      }
      const source = paragraphs.join('\n\n');
      expect(scan(source), `seed ${seed}: ${JSON.stringify(source)}`).toEqual(expected);
    }
  });
});

describe('matchMathSpan', () => {
  it('matches the span opening at an offset', () => {
    expect(matchMathSpan('a $x$ b', 2)).toEqual({
      display: 'inline',
      from: 2,
      to: 5,
      bodyFrom: 3,
      bodyTo: 4,
    });
    expect(matchMathSpan('$$x$$', 0)?.display).toBe('display');
  });

  it('returns null where there is no dollar, or an escaped one', () => {
    expect(matchMathSpan('a $x$', 0)).toBeNull();
    expect(matchMathSpan('\\$x$', 1)).toBeNull();
    expect(matchMathSpan('$x$', -1)).toBeNull();
    expect(matchMathSpan('$x$', 3)).toBeNull();
  });

  it('does not look past the limit', () => {
    expect(matchMathSpan('$x$ and $y$', 0, 2)).toBeNull();
    expect(matchMathSpan('$x$ and $y$', 0, 3)).not.toBeNull();
    expect(matchMathSpan('$$x$$', 0, 4)).toBeNull();
  });

  it('ignores code, which the caller is expected to know about', () => {
    expect(matchMathSpan('`$x$`', 1)).not.toBeNull();
  });
});
