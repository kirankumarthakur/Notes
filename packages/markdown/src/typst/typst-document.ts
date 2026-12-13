import type { TypstCompileOptions, TypstFragment } from './typst-compiler';
import { cssColorToTypst } from './typst-color';

/**
 * Height of the measuring strut, in em of the surrounding text. An inline fragment that rises
 * further than this above its baseline cannot be measured and reports no baseline.
 */
export const STRUT_HEIGHT_EM = 100;

/**
 * Space above and below a block markup fragment, in em. Typst sizes a line of text from its
 * cap height down to its baseline, so on a page with no margin the ascenders of the first line
 * and the descenders of the last would be cut off.
 */
const BLOCK_MARKUP_MARGIN_EM = 0.3;

/** Where one fragment's output is in the compiled document; page indices count from zero. */
export interface TypstFragmentPages {
  /** The page that shows the fragment. */
  readonly renderPage: number;
  /**
   * For inline fragments, a page with the same content hidden beside a strut of
   * {@link STRUT_HEIGHT_EM}: its height minus the strut's is the fragment's descent.
   */
  readonly strutPage: number | null;
}

/** A Typst document that typesets a batch of fragments, one page (or two) per fragment. */
export interface TypstDocument {
  readonly source: string;
  /** One entry per fragment, in order. */
  readonly fragmentPages: readonly TypstFragmentPages[];
  readonly pageCount: number;
}

// Inline fragments are sized by the line they sit in. Typst pads an inline equation's line box
// by text edges and trims it by a share of the paragraph leading; with zero leading and edges at
// the glyph bounds the box is exactly the ink, which is what the SVG must not crop.
const INLINE_RULES =
  '#set par(leading: 0pt, spacing: 0pt)\n#set text(top-edge: "bounds", bottom-edge: "bounds")\n';

// Counters would otherwise run on from one fragment's page to the next, and a fragment's
// numbering would depend on what it happened to be batched with.
const COUNTER_RESET = '#counter(math.equation).update(0);#counter(heading).update(0);';

/**
 * Builds the Typst document for a batch of fragments.
 *
 * Every fragment is typeset on a page of its own, sized to its content, so that page sizes are
 * the fragments' sizes. Fragment and preamble reach Typst as string literals passed to `eval`,
 * never as document source: a fragment cannot close a scope it did not open, redefine what a
 * later fragment sees, or break the document for the others — at worst its own `eval` fails.
 * The preamble is evaluated in front of each fragment, so its definitions and its `set` and
 * `show` rules apply as if the fragment were written right after it.
 *
 * @throws RangeError if `fontSizePx` or `blockWidthPx` is not a positive finite number, or
 *   `textColor` cannot be read.
 */
export function buildTypstDocument(
  fragments: readonly TypstFragment[],
  options: TypstCompileOptions,
): TypstDocument {
  const { fontSizePx, blockWidthPx } = options;
  if (!Number.isFinite(fontSizePx) || fontSizePx <= 0) {
    throw new RangeError(`fontSizePx must be a positive number, got ${fontSizePx}`);
  }
  if (blockWidthPx !== undefined && (!Number.isFinite(blockWidthPx) || blockWidthPx <= 0)) {
    throw new RangeError(`blockWidthPx must be a positive number, got ${blockWidthPx}`);
  }

  // One CSS pixel of the host page is one Typst point, so the SVG's own size is right at the
  // host's font size.
  const lines = [
    '#set page(width: auto, height: auto, margin: 0pt, fill: none)',
    `#set text(size: ${formatPoints(fontSizePx)}, fill: ${cssColorToTypst(options.textColor)})`,
    '#let inkleaf-inline(source, strut-source) = {',
    '  page(eval(source, mode: "markup"))',
    '  page(hide(eval(strut-source, mode: "markup")))',
    '}',
    '#let inkleaf-block(source, width, margin-y) = page(',
    '  width: width,',
    '  margin: (x: 0pt, y: margin-y),',
    '  eval(source, mode: "markup"),',
    ')',
  ];

  const prefix = `${COUNTER_RESET}\n${options.preamble}\n`;
  const strut = `#box(width: 0pt, height: ${formatPoints(STRUT_HEIGHT_EM * fontSizePx)});`;
  const fragmentPages: TypstFragmentPages[] = [];
  let pageCount = 0;

  for (const fragment of fragments) {
    if (fragment.display === 'inline') {
      const body = fragment.isMath ? `$${fragment.source.trim()}$` : fragment.source.trim();
      const source = `${prefix}${INLINE_RULES}${body}`;
      const strutSource = `${prefix}${INLINE_RULES}${strut}${body}`;
      lines.push(`#inkleaf-inline(${toTypstString(source)}, ${toTypstString(strutSource)})`);
      fragmentPages.push({ renderPage: pageCount, strutPage: pageCount + 1 });
      pageCount += 2;
    } else {
      const source = `${prefix}${fragment.isMath ? `$ ${fragment.source} $` : fragment.source}`;
      const width =
        fragment.isMath || blockWidthPx === undefined ? 'auto' : formatPoints(blockWidthPx);
      const marginY = fragment.isMath ? '0pt' : `${BLOCK_MARKUP_MARGIN_EM}em`;
      lines.push(`#inkleaf-block(${toTypstString(source)}, ${width}, ${marginY})`);
      fragmentPages.push({ renderPage: pageCount, strutPage: null });
      pageCount += 1;
    }
  }

  return { source: `${lines.join('\n')}\n`, fragmentPages, pageCount };
}

/** A Typst string literal holding exactly `text`. */
function toTypstString(text: string): string {
  const escaped = text
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r')
    .replace(/\t/g, '\\t');
  return `"${escaped}"`;
}

/** A length in points, in plain decimal notation (Typst does not read exponents). */
function formatPoints(points: number): string {
  return `${points.toFixed(4)}pt`;
}
