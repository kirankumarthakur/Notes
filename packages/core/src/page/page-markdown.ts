import type { PageReader, TextBlockElement } from './page-document';

/**
 * The line height of body text in page units (a 16-unit font at 1.5), used to decide which text
 * blocks sit on the same row. Reading order only needs it roughly, so it is a default here rather
 * than a dependency on the editor's metrics.
 */
export const DEFAULT_TEXT_LINE_HEIGHT = 24;

export interface ReadingOrderOptions {
  /** Blocks whose tops are closer than this, in page units, read as one row. */
  readonly lineHeight?: number;
}

function compareIds(first: TextBlockElement, second: TextBlockElement): number {
  return first.id < second.id ? -1 : first.id > second.id ? 1 : 0;
}

/**
 * The page's text blocks in reading order: top to bottom, and left to right among blocks whose
 * tops are within one line height of the first block of their row. Blocks at the same position
 * are ordered by id, so the result is the same on every replica.
 */
export function listTextBlocksInReadingOrder(
  page: PageReader,
  options: ReadingOrderOptions = {},
): TextBlockElement[] {
  const lineHeight = options.lineHeight ?? DEFAULT_TEXT_LINE_HEIGHT;
  const byTop = page
    .listElements()
    .filter((element): element is TextBlockElement => element.kind === 'text')
    .sort((first, second) => first.y - second.y || first.x - second.x || compareIds(first, second));

  const ordered: TextBlockElement[] = [];
  let row: TextBlockElement[] = [];
  const finishRow = (): void => {
    row.sort(
      (first, second) => first.x - second.x || first.y - second.y || compareIds(first, second),
    );
    ordered.push(...row);
    row = [];
  };
  for (const block of byTop) {
    // Measured from the row's first block, so a staircase of blocks cannot chain into one row.
    const rowTop = row[0]?.y;
    if (rowTop !== undefined && block.y - rowTop >= lineHeight) {
      finishRow();
    }
    row.push(block);
  }
  finishRow();
  return ordered;
}

/** A block's Markdown without the blank lines around it; inner lines are left exactly as typed. */
function trimBlankEdges(markdown: string): string {
  return markdown.replace(/^(?:[ \t]*\r?\n)+/, '').replace(/\s+$/, '');
}

/**
 * Exports a page as one Markdown document: the source of its text blocks in reading order,
 * separated by blank lines. Empty blocks are skipped.
 *
 * Text is exported exactly as written, so images a block refers to stay `asset:<sha256>` links
 * and page links stay `inkleaf:page/<pageId>`. Strokes and free-standing images are not part of
 * the Markdown export.
 */
export function pageToMarkdown(page: PageReader, options: ReadingOrderOptions = {}): string {
  const blocks: string[] = [];
  for (const block of listTextBlocksInReadingOrder(page, options)) {
    const markdown = trimBlankEdges(page.getTextBlockMarkdown(block.id) ?? '');
    if (markdown !== '') {
      blocks.push(markdown);
    }
  }
  return blocks.length === 0 ? '' : `${blocks.join('\n\n')}\n`;
}
