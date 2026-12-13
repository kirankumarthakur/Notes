import type { PageReader } from './page-document';
import type { ReadingOrderOptions } from './page-markdown';
import { listTextBlocksInReadingOrder } from './page-markdown';

/**
 * Reduces Markdown source to the words a person would search for. This is a heuristic for the
 * search index, not a Markdown parser: it removes the marks that would otherwise split or
 * pollute words, and keeps everything else — including math source, which people do search for.
 */
function stripMarkdownSyntax(markdown: string): string {
  return (
    markdown
      // Fence lines of code blocks (the code itself stays searchable).
      .replace(/^[ \t]*(?:```|~~~).*$/gm, '')
      // Images and links keep their text; targets are dropped.
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      // Horizontal rules and table delimiter rows.
      .replace(/^[ \t]*(?:[-*_][ \t]*){3,}$/gm, '')
      .replace(/^[ \t]*\|?[ \t]*:?-{3,}:?[ \t]*(?:\|[ \t]*:?-{3,}:?[ \t]*)*\|?[ \t]*$/gm, '')
      // Line prefixes: quotes, headings, list bullets and numbers, task boxes.
      .replace(/^[ \t]*(?:>[ \t]*)+/gm, '')
      .replace(/^[ \t]*#{1,6}[ \t]+/gm, '')
      .replace(/^[ \t]*(?:[-*+]|\d+[.)])[ \t]+/gm, '')
      .replace(/^\[[ xX]\][ \t]+/gm, '')
      // Emphasis, strikethrough and code marks. Underscores are removed only as a matched pair
      // around a phrase, so `snake_case` and subscripts in math keep theirs.
      .replace(/\*+|~~|`+/g, '')
      .replace(/(^|[^\p{L}\p{N}_])(_{1,3})(?=\S)([^_\n]*?\S)\2(?![\p{L}\p{N}_])/gmu, '$1$3')
      .replace(/\|/g, ' ')
  );
}

function collapseWhitespace(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/[ \t\r]+/g, ' ').trim())
    .filter((line) => line !== '')
    .join('\n');
}

/**
 * The page's text as plain lines for the search index: its text blocks in reading order with
 * Markdown marks removed and whitespace collapsed. Link and image targets are dropped; math
 * source is kept. Strokes and images contribute nothing.
 */
export function extractPageText(page: PageReader, options: ReadingOrderOptions = {}): string {
  const blocks: string[] = [];
  for (const block of listTextBlocksInReadingOrder(page, options)) {
    const text = collapseWhitespace(stripMarkdownSyntax(page.getTextBlockMarkdown(block.id) ?? ''));
    if (text !== '') {
      blocks.push(text);
    }
  }
  return blocks.join('\n');
}
