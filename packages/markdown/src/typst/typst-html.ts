import { escapeHtml } from '../html-escape';
import type { TypstDisplay, TypstResult } from './typst-compiler';

/** What {@link typstResultToHtml} needs to know about the fragment a result belongs to. */
export interface TypstHtmlContext {
  readonly display: TypstDisplay;
  /** The fragment's source: the image's text alternative, and the tooltip of an error. */
  readonly source: string;
}

/** A `data:` URL for a compiled fragment's SVG, for the `src` of an `<img>`. */
export function typstSvgDataUrl(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

/**
 * HTML for a compiled Typst fragment, the same in the editor and in an export.
 *
 * A rendering becomes an `<img class="typst-image">` sized in em, so it scales with the text
 * around it; an inline one is shifted down by its descent so that it sits on the text baseline.
 * A block rendering is wrapped in `<span class="typst-display">` (a span, so it is valid inside
 * a paragraph; style it `display: block`). The SVG is only ever referenced through `<img>`, where
 * scripts in it cannot run and it cannot load anything.
 *
 * A failure becomes `<span class="typst-error">` listing the diagnostics. Diagnostics quote
 * untrusted source, so they and the source are escaped.
 */
export function typstResultToHtml(result: TypstResult, context: TypstHtmlContext): string {
  if (!result.ok) {
    const message = result.diagnostics.join('; ') || 'Typst could not compile this';
    return `<span class="typst-error" title="${escapeHtml(context.source)}">${escapeHtml(message)}</span>`;
  }

  const styles = [`width:${result.widthEm}em`, `height:${result.heightEm}em`];
  if (context.display === 'inline' && result.baselineEm !== null) {
    const descentEm = Math.round((result.heightEm - result.baselineEm) * 1e4) / 1e4;
    styles.push(`vertical-align:${-descentEm}em`);
  }
  const image =
    `<img class="typst-image" alt="${escapeHtml(context.source)}" ` +
    `src="${escapeHtml(typstSvgDataUrl(result.svg))}" style="${styles.join(';')}">`;
  return context.display === 'block' ? `<span class="typst-display">${image}</span>` : image;
}
