import { scanMathSpans } from '@inkleaf/markdown';
import type { MathSpan } from '@inkleaf/markdown';
import { describe, expect, it } from 'vitest';
import { MATH_NODE, markdownParser } from './markdown-language';
import { createSeededRandom } from './testing/seeded-random';

interface ParsedNode {
  readonly name: string;
  readonly from: number;
  readonly to: number;
  readonly text: string;
}

function parseNodes(source: string): ParsedNode[] {
  const nodes: ParsedNode[] = [];
  markdownParser.parse(source).iterate({
    enter: (node) => {
      nodes.push({
        name: node.name,
        from: node.from,
        to: node.to,
        text: source.slice(node.from, node.to),
      });
    },
  });
  return nodes;
}

function nodesNamed(source: string, ...names: string[]): ParsedNode[] {
  return parseNodes(source).filter((node) => names.includes(node.name));
}

function mathTexts(source: string): string[] {
  return nodesNamed(source, MATH_NODE.inline, MATH_NODE.display).map((node) => node.text);
}

/** The math in the tree, in the scanner's terms. */
function parsedMathSpans(source: string): MathSpan[] {
  const spans: MathSpan[] = [];
  const marks: ParsedNode[] = [];
  let open: ParsedNode | null = null;
  for (const node of parseNodes(source)) {
    if (node.name === MATH_NODE.inline || node.name === MATH_NODE.display) {
      open = node;
      marks.length = 0;
    } else if (node.name === MATH_NODE.mark && open !== null) {
      marks.push(node);
      const [opening, closing] = marks;
      if (opening !== undefined && closing !== undefined) {
        spans.push({
          display: open.name === MATH_NODE.display ? 'display' : 'inline',
          from: open.from,
          to: open.to,
          bodyFrom: opening.to,
          bodyTo: closing.from,
        });
        open = null;
      }
    }
  }
  return spans;
}

describe('math in the Markdown tree', () => {
  it('finds inline math with its delimiters as marks', () => {
    const source = 'Energy is $E = mc^2$ here.';
    expect(nodesNamed(source, MATH_NODE.inline)).toEqual([
      { name: MATH_NODE.inline, from: 10, to: 20, text: '$E = mc^2$' },
    ]);
    expect(nodesNamed(source, MATH_NODE.mark).map((mark) => [mark.from, mark.to])).toEqual([
      [10, 11],
      [19, 20],
    ]);
  });

  it('finds display math on one line and across several', () => {
    expect(nodesNamed('$$a + b$$', MATH_NODE.display)).toHaveLength(1);
    const source = 'Before\n\n$$\n\\int_0^1 x\\,dx\n$$\n\nAfter';
    const [display] = nodesNamed(source, MATH_NODE.display);
    expect(display?.text).toBe('$$\n\\int_0^1 x\\,dx\n$$');
    expect(nodesNamed(source, MATH_NODE.mark).map((mark) => mark.text)).toEqual(['$$', '$$']);
  });

  it('treats an escaped dollar as text', () => {
    expect(mathTexts('It costs \\$5 and \\$6.')).toEqual([]);
    expect(nodesNamed('a \\$ b', 'Escape').map((node) => node.text)).toEqual(['\\$']);
    // An escaped backslash leaves the dollar after it a real delimiter.
    expect(mathTexts('a \\\\$x$ b')).toEqual(['$x$']);
    // Inside math an escaped dollar does not close the span.
    expect(mathTexts('$a \\$ b$')).toEqual(['$a \\$ b$']);
  });

  it('keeps prices as text', () => {
    expect(mathTexts('costs $5 and $10')).toEqual([]);
    expect(mathTexts('$5-$10')).toEqual([]);
    expect(mathTexts('$2x + 1$')).toEqual(['$2x + 1$']);
  });

  it('never finds math inside code', () => {
    expect(mathTexts('`$x$` and $y$')).toEqual(['$y$']);
    expect(mathTexts('```\n$x$\n```\n\n$y$')).toEqual(['$y$']);
    expect(mathTexts('~~~\n$$\nx\n$$\n~~~')).toEqual([]);
  });

  it('does not parse Markdown inside math', () => {
    const source = '$a *b* c$ and *d*';
    expect(nodesNamed(source, 'Emphasis').map((node) => node.text)).toEqual(['*d*']);
    expect(nodesNamed('$[x](y)$', 'Link')).toEqual([]);
  });

  it('keeps display math whole when a body line looks like a block', () => {
    const source = '$$\nx\n- y\n# z\n> w\n$$\n';
    expect(mathTexts(source)).toEqual(['$$\nx\n- y\n# z\n> w\n$$']);
    expect(nodesNamed(source, 'BulletList', 'ATXHeading1', 'Blockquote')).toEqual([]);
  });

  it('starts display math on a line that follows text without a blank line', () => {
    const source = 'Therefore:\n$$\nx\n- y\n$$';
    expect(mathTexts(source)).toEqual(['$$\nx\n- y\n$$']);
  });

  it('closes display math that opened in the middle of a line', () => {
    expect(mathTexts('so $$\nx + y\n$$ holds')).toEqual(['$$\nx + y\n$$']);
  });

  it('parses what follows the closing delimiter on its line', () => {
    const source = '$$\nx\n$$ and *more*';
    expect(mathTexts(source)).toEqual(['$$\nx\n$$']);
    expect(nodesNamed(source, 'Emphasis').map((node) => node.text)).toEqual(['*more*']);
  });

  it('leaves unclosed display math as a paragraph that a blank line ends', () => {
    const source = '$$\nx *y*\n\n- item';
    expect(mathTexts(source)).toEqual([]);
    expect(nodesNamed(source, 'Emphasis').map((node) => node.text)).toEqual(['*y*']);
    expect(nodesNamed(source, 'BulletList')).toHaveLength(1);
  });

  it('does not let math run across a code fence', () => {
    const source = '$$\nx\n```\ncode\n```\n$$';
    expect(mathTexts(source)).toEqual([]);
    expect(nodesNamed(source, 'FencedCode')).toHaveLength(1);
  });

  it('finds display math inside a list item and ends it with the item', () => {
    const source = '- item\n\n  $$\n  x\n  $$\n- next';
    expect(mathTexts(source)).toEqual(['$$\n  x\n  $$']);
    expect(nodesNamed(source, 'ListItem')).toHaveLength(2);
    const unclosed = '- $$\n  x\n- next $y$';
    expect(mathTexts(unclosed)).toEqual(['$y$']);
    expect(nodesNamed(unclosed, 'ListItem')).toHaveLength(2);
  });

  it('agrees with the scanner on the documented examples', () => {
    for (const source of [
      '$$ $$\nx\n$$',
      '$$$x$',
      '$$$$x$$',
      '$$\n$$\nx\n$$',
      'a $x$$y$ b',
      'a $ x$ b $y $ c',
      '$a$1 $b$',
      'text $$a$$ text $b$',
    ]) {
      expect(parsedMathSpans(source), JSON.stringify(source)).toEqual(scanMathSpans(source));
    }
  });

  it('agrees with the scanner on random sources', () => {
    // Characters that start other block constructs (lists, headings, quotes, HTML, links) are
    // left out: where the scanner and Markdown's block structure differ is specified by the
    // tests above, not by chance.
    const tokens = [
      '$',
      '$',
      '$$',
      '\\',
      '`',
      '``',
      ' ',
      ' ',
      'a',
      'b',
      '1',
      '_',
      ',',
      '\n',
      '\n\n',
    ];
    const random = createSeededRandom(0x1eaf);
    for (let round = 0; round < 1500; round += 1) {
      const length = 1 + Math.floor(random() * 24);
      let source = '';
      for (let index = 0; index < length; index += 1) {
        source += tokens[Math.floor(random() * tokens.length)] ?? '';
      }
      // Four leading spaces would make an indented code block, which the scanner does not know.
      source = source.replace(/^ +/gm, '');
      expect(parsedMathSpans(source), JSON.stringify(source)).toEqual(scanMathSpans(source));
    }
  });
});

describe('other Markdown extensions', () => {
  it('parses task lists, strikethrough and tables', () => {
    expect(nodesNamed('- [ ] todo\n- [x] done', 'TaskMarker').map((node) => node.text)).toEqual([
      '[ ]',
      '[x]',
    ]);
    expect(nodesNamed('~~gone~~', 'Strikethrough')).toHaveLength(1);
    expect(nodesNamed('| a | b |\n| - | - |\n| 1 | 2 |', 'Table')).toHaveLength(1);
  });
});
