import { describe, expect, it } from 'vitest';
import { ASSET_HASH, image, penStroke, textBlock } from '../testing/page-fixtures';
import { extractPageText } from './page-text';
import { createPageDocument } from './yjs-page-document';

function textOf(markdown: string): string {
  const page = createPageDocument();
  page.addTextBlock(textBlock(markdown));
  return extractPageText(page);
}

describe('extractPageText', () => {
  it('is empty for a page without text', () => {
    const page = createPageDocument();
    page.addStroke(penStroke());
    page.addImage(image());
    page.addTextBlock(textBlock('\n  \n'));
    expect(extractPageText(page)).toBe('');
  });

  it('lists the blocks in reading order, one line per line of text', () => {
    const page = createPageDocument();
    page.addTextBlock(textBlock('below', { y: 200 }));
    page.addTextBlock(textBlock('right', { x: 500, y: 0 }));
    page.addTextBlock(textBlock('left\n\nsecond line', { x: 0, y: 5 }));
    expect(extractPageText(page)).toBe('left\nsecond line\nright\nbelow');
  });

  it('removes heading, quote, list and task marks', () => {
    expect(
      textOf(
        [
          '# Title',
          '### Sub title',
          '> quoted text',
          '> > nested quote',
          '- bullet',
          '  * nested bullet',
          '+ plus bullet',
          '1. first',
          '2) second',
          '- [ ] open task',
          '- [x] done task',
        ].join('\n'),
      ),
    ).toBe(
      [
        'Title',
        'Sub title',
        'quoted text',
        'nested quote',
        'bullet',
        'nested bullet',
        'plus bullet',
        'first',
        'second',
        'open task',
        'done task',
      ].join('\n'),
    );
  });

  it('removes emphasis, strikethrough and code marks but keeps the words', () => {
    expect(textOf('**bold** and *italic*, __strong__ and _emphasis_, ~~gone~~, `code`')).toBe(
      'bold and italic, strong and emphasis, gone, code',
    );
    expect(textOf('keep snake_case_names and a_b')).toBe('keep snake_case_names and a_b');
  });

  it('keeps link and image text and drops their targets', () => {
    expect(
      textOf(
        `See [the docs](https://example.org/a_b) and ![a diagram](asset:${ASSET_HASH}) or [page](inkleaf:page/0123456789abcdef).`,
      ),
    ).toBe('See the docs and a diagram or page.');
  });

  it('keeps code and math source, dropping only the fences', () => {
    expect(textOf('```ts\nconst answer = 42;\n```\n\nand $x_1 + y_{2}$\n\n~~~\nplain\n~~~')).toBe(
      'const answer = 42;\nand $x_1 + y_{2}$\nplain',
    );
  });

  it('drops rules and table scaffolding, keeping cell text', () => {
    expect(
      textOf('above\n\n---\n\n| Name | Value |\n| ---- | :---: |\n| a | 1 |\n\n* * *\nbelow'),
    ).toBe('above\nName Value\na 1\nbelow');
  });

  it('collapses whitespace', () => {
    expect(textOf('  spaced \t out   words  \r\n\n\n\nnext\t')).toBe('spaced out words\nnext');
  });
});
