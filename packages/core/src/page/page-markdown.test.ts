import { describe, expect, it } from 'vitest';
import type { ElementId } from '../ids';
import { ASSET_HASH, image, penStroke, textBlock } from '../testing/page-fixtures';
import { listTextBlocksInReadingOrder, pageToMarkdown } from './page-markdown';
import { createPageDocument } from './yjs-page-document';

describe('listTextBlocksInReadingOrder', () => {
  it('reads top to bottom, and left to right within a row', () => {
    const page = createPageDocument();
    const bottom = page.addTextBlock(textBlock('bottom', { x: 0, y: 300 }));
    const topRight = page.addTextBlock(textBlock('top right', { x: 400, y: 10 }));
    const topLeft = page.addTextBlock(textBlock('top left', { x: 20, y: 20 }));
    const middle = page.addTextBlock(textBlock('middle', { x: 200, y: 100 }));
    expect(listTextBlocksInReadingOrder(page).map((block) => block.id)).toEqual([
      topLeft,
      topRight,
      middle,
      bottom,
    ]);
  });

  it('treats tops within one line height as the same row, measured from the row’s first block', () => {
    const page = createPageDocument();
    const ids: Record<string, ElementId> = {
      a: page.addTextBlock(textBlock('a', { x: 300, y: 0 })),
      b: page.addTextBlock(textBlock('b', { x: 200, y: 20 })),
      // 40 below `a`: a new row, although only 20 below `b`.
      c: page.addTextBlock(textBlock('c', { x: 100, y: 40 })),
      d: page.addTextBlock(textBlock('d', { x: 0, y: 63 })),
    };
    const order = (lineHeight?: number): string[] =>
      listTextBlocksInReadingOrder(page, lineHeight === undefined ? {} : { lineHeight }).map(
        (block) => Object.keys(ids).find((name) => ids[name] === block.id) ?? '?',
      );
    expect(order()).toEqual(['b', 'a', 'd', 'c']);
    expect(order(100)).toEqual(['d', 'c', 'b', 'a']);
    expect(order(1)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('orders blocks at the same position by id', () => {
    const page = createPageDocument();
    const ids = [
      page.addTextBlock(textBlock('one', { x: 5, y: 5 })),
      page.addTextBlock(textBlock('two', { x: 5, y: 5 })),
      page.addTextBlock(textBlock('three', { x: 5, y: 5 })),
    ];
    expect(listTextBlocksInReadingOrder(page).map((block) => block.id)).toEqual([...ids].sort());
  });
});

describe('pageToMarkdown', () => {
  it('is empty for a page without text', () => {
    const page = createPageDocument();
    page.addStroke(penStroke());
    page.addImage(image());
    page.addTextBlock(textBlock('   \n\n'));
    expect(pageToMarkdown(page)).toBe('');
  });

  it('joins text blocks in reading order with blank lines', () => {
    const page = createPageDocument();
    page.addTextBlock(textBlock('Second paragraph.', { y: 200 }));
    page.addTextBlock(textBlock('# Title', { y: 0 }));
    page.addTextBlock(textBlock('- one\n- two', { y: 100 }));
    page.addStroke(penStroke());
    expect(pageToMarkdown(page)).toBe('# Title\n\n- one\n- two\n\nSecond paragraph.\n');
  });

  it('exports the text exactly as written, including math, asset and page links', () => {
    const source = [
      '## Notes  ',
      '',
      `![diagram](asset:${ASSET_HASH})`,
      '',
      'Euler: $e^{i\\pi} + 1 = 0$ and',
      '',
      '$$',
      '\\int_0^1 x^2 \\, dx',
      '$$',
      '',
      '    indented code',
      '',
      'See [the other page](inkleaf:page/0123456789abcdef).',
    ].join('\n');
    const page = createPageDocument();
    page.addTextBlock(textBlock(source));
    expect(pageToMarkdown(page)).toBe(`${source}\n`);
  });

  it('trims only the blank lines around a block', () => {
    const page = createPageDocument();
    page.addTextBlock(textBlock('\n\n    code block\n\ntext  \n\n\n', { y: 0 }));
    page.addTextBlock(textBlock('next', { y: 100 }));
    expect(pageToMarkdown(page)).toBe('    code block\n\ntext\n\nnext\n');
  });

  it('round-trips: a page made from its own export exports the same Markdown', () => {
    const page = createPageDocument();
    page.addTextBlock(textBlock('# Heading\n\nIntro with *emphasis*.', { y: 0 }));
    page.addTextBlock(textBlock('1. first\n2. second', { y: 120, x: 10 }));
    page.addTextBlock(textBlock('> quote', { y: 120, x: 300 }));
    page.addTextBlock(textBlock('```ts\nconst a = 1;\n```', { y: 400 }));
    const exported = pageToMarkdown(page);

    const reimported = createPageDocument();
    reimported.addTextBlock(textBlock(exported));
    expect(pageToMarkdown(reimported)).toBe(exported);
    expect(exported).toBe(
      '# Heading\n\nIntro with *emphasis*.\n\n1. first\n2. second\n\n> quote\n\n```ts\nconst a = 1;\n```\n',
    );
  });

  it('follows edits', () => {
    const page = createPageDocument();
    const id = page.addTextBlock(textBlock('draft'));
    page.setTextBlockMarkdown(id, 'final');
    expect(pageToMarkdown(page)).toBe('final\n');
    page.removeElements([id]);
    expect(pageToMarkdown(page)).toBe('');
  });
});
