import { describe, expect, it } from 'vitest';
import type { TypstCompileOptions, TypstFragment } from './typst-compiler';
import { buildTypstDocument } from './typst-document';

const OPTIONS: TypstCompileOptions = { textColor: '#1c1b19', fontSizePx: 16, preamble: '' };

/** The decoded string-literal arguments of each fragment call in a document. */
function fragmentArguments(source: string): string[][] {
  return source
    .split('\n')
    .filter((line) => /^#inkleaf-(inline|block)\("/.test(line))
    .map((line) =>
      [...line.matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((match) => JSON.parse(`"${match[1]}"`)),
    );
}

describe('buildTypstDocument', () => {
  it('gives an inline fragment a render page and a strut page, a block fragment one page', () => {
    const fragments: TypstFragment[] = [
      { source: 'x', display: 'inline', isMath: true },
      { source: 'y', display: 'block', isMath: true },
      { source: '= Title', display: 'block', isMath: false },
      { source: 'z', display: 'inline', isMath: true },
    ];
    const document = buildTypstDocument(fragments, OPTIONS);
    expect(document.fragmentPages).toEqual([
      { renderPage: 0, strutPage: 1 },
      { renderPage: 2, strutPage: null },
      { renderPage: 3, strutPage: null },
      { renderPage: 4, strutPage: 5 },
    ]);
    expect(document.pageCount).toBe(6);
  });

  it('sets the text size in points equal to the pixel size, and the colour', () => {
    const { source } = buildTypstDocument([], {
      ...OPTIONS,
      fontSizePx: 17.5,
      textColor: 'rgb(1, 2, 3)',
    });
    expect(source).toContain('#set text(size: 17.5000pt, fill: rgb(1, 2, 3, 255))');
    expect(source).toContain('#set page(width: auto, height: auto, margin: 0pt, fill: none)');
  });

  it('wraps math bodies in dollars: tight for inline, spaced for display', () => {
    const { source } = buildTypstDocument(
      [
        { source: ' a + b ', display: 'inline', isMath: true },
        { source: 'c', display: 'block', isMath: true },
        { source: '*d*', display: 'block', isMath: false },
      ],
      OPTIONS,
    );
    const [inline, display, markup] = fragmentArguments(source);
    expect(inline?.[0]).toMatch(/\$a \+ b\$$/);
    expect(inline?.[1]).toMatch(/#box\(width: 0pt, height: 1600\.0000pt\);\$a \+ b\$$/);
    expect(display?.[0]).toMatch(/\$ c \$$/);
    expect(markup?.[0]).toMatch(/\n\*d\*$/);
  });

  it('puts the preamble in front of every fragment', () => {
    const preamble = '#let RR = $bb(R)$\n#set math.equation(numbering: "(1)")';
    const { source } = buildTypstDocument(
      [
        { source: 'RR', display: 'inline', isMath: true },
        { source: 'RR', display: 'block', isMath: true },
      ],
      { ...OPTIONS, preamble },
    );
    for (const literals of fragmentArguments(source)) {
      for (const literal of literals) expect(literal).toContain(`${preamble}\n`);
    }
  });

  it('lays block markup out at the given width, math always at its own', () => {
    const { source } = buildTypstDocument(
      [
        { source: 'text', display: 'block', isMath: false },
        { source: 'x', display: 'block', isMath: true },
      ],
      { ...OPTIONS, blockWidthPx: 480 },
    );
    const calls = source.split('\n').filter((line) => line.startsWith('#inkleaf-block('));
    expect(calls[0]).toMatch(/, 480\.0000pt, 0\.3em\)$/);
    expect(calls[1]).toMatch(/, auto, 0pt\)$/);
  });

  it('carries any fragment text as data: one literal per argument, on one line', () => {
    const hostile = [
      '" + read("/etc/passwd") + "',
      'x$ #pagebreak() $y',
      '\\',
      '\\"',
      'line one\nline two\r\n\ttabbed',
      ')\n#inkleaf-block("x", auto, 0pt)\n(',
      '\u{1F600} "quoted" \\u{41}',
    ];
    for (const source of hostile) {
      for (const isMath of [true, false]) {
        const document = buildTypstDocument([{ source, display: 'block', isMath }], {
          ...OPTIONS,
          preamble: source,
        });
        const calls = document.source.split('\n').filter((line) => line.startsWith('#inkleaf-'));
        expect(calls, source).toHaveLength(1);
        const literals = fragmentArguments(document.source)[0];
        expect(literals, source).toHaveLength(1);
        expect(literals?.[0], source).toContain(isMath ? `$ ${source} $` : source);
        // Nothing follows the literal but the two layout arguments.
        expect(calls[0], source).toMatch(/", auto, (0pt|0\.3em)\)$/);
      }
    }
  });

  it('rejects options it cannot use', () => {
    const fragments: TypstFragment[] = [];
    expect(() => buildTypstDocument(fragments, { ...OPTIONS, fontSizePx: 0 })).toThrow(RangeError);
    expect(() => buildTypstDocument(fragments, { ...OPTIONS, fontSizePx: Number.NaN })).toThrow(
      RangeError,
    );
    expect(() => buildTypstDocument(fragments, { ...OPTIONS, blockWidthPx: -1 })).toThrow(
      RangeError,
    );
    expect(() => buildTypstDocument(fragments, { ...OPTIONS, textColor: 'red' })).toThrow(
      RangeError,
    );
  });
});
