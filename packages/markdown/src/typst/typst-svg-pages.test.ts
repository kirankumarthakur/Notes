// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { extractSvgPages } from './typst-svg-pages';

// The shape of what typst.ts renders for a three-page document, reduced to what matters here.
const DOCUMENT_SVG = [
  '<svg class="typst-doc" viewBox="0 0 119 153" width="119" height="153"',
  ' xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"',
  ' xmlns:h5="http://www.w3.org/1999/xhtml">',
  '<style type="text/css">svg { fill: none; }</style>',
  '<defs class="glyph">',
  '<path id="gA/1" class="outline_glyph" d="M 0 0 L 1 1"/>',
  '<path id="gB+2" class="outline_glyph" d="M 0 0 L 2 2"/>',
  '<path id="gC3" class="outline_glyph" d="M 0 0 L 3 3"/>',
  '</defs>',
  '<defs class="clip-path">',
  '<clipPath id="clip1"><use href="#gC3"/></clipPath>',
  '<linearGradient id="grad1"><stop offset="0%" stop-color="#ff0000"/></linearGradient>',
  '</defs>',
  '<g class="typst-page" transform="translate(0, 0)" data-page-width="52" data-page-height="11">',
  '<g class="typst-text" fill="#1c1b19"><use x="0" y="0" href="#gA/1"/>',
  '<g><foreignObject x="0" y="0" width="5" height="5"><h5:div class="tsel">x</h5:div></foreignObject></g>',
  '</g></g>',
  '<g class="typst-page" transform="translate(0, 11)" data-page-width="52" data-page-height="100">',
  '<g class="typst-text" fill="#1c1b19"><use href="#gA/1"/><use href="#gB+2"/></g>',
  '<path d="M 0 0 L 9 9" fill="url(#grad1)" clip-path="url(#clip1)"/>',
  '</g>',
  '<g class="typst-page" transform="translate(0, 111)" data-page-width="119" data-page-height="42">',
  '<path d="M 0 0 L 5 5" stroke="#000"/>',
  '</g>',
  '</svg>',
].join('');

function parse(svg: string): Document {
  return new DOMParser().parseFromString(svg, 'image/svg+xml');
}

function definitionIds(svg: string): string[] {
  return [...parse(svg).querySelectorAll('defs > *')].map((node) => node.getAttribute('id') ?? '');
}

describe('extractSvgPages', () => {
  it('returns one standalone SVG per requested page, sized exactly', () => {
    const [first, third] = extractSvgPages(DOCUMENT_SVG, [
      { page: 0, widthPt: 51.0887, heightPt: 10.928 },
      { page: 2, widthPt: 118.0907, heightPt: 41.208 },
    ]);
    const root = parse(first ?? '').documentElement;
    expect(root.localName).toBe('svg');
    expect(root.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(root.getAttribute('viewBox')).toBe('0 0 51.089 10.928');
    expect(root.getAttribute('width')).toBe('51.089');
    expect(root.getAttribute('height')).toBe('10.928');
    expect(parse(third ?? '').documentElement.getAttribute('viewBox')).toBe('0 0 118.091 41.208');
  });

  it('moves the page to the origin and keeps only that page', () => {
    const [second] = extractSvgPages(DOCUMENT_SVG, [{ page: 1, widthPt: 52, heightPt: 100 }]);
    const pages = parse(second ?? '').querySelectorAll('.typst-page');
    expect(pages).toHaveLength(1);
    expect(pages[0]?.hasAttribute('transform')).toBe(false);
    expect(pages[0]?.getAttribute('data-page-height')).toBe('100');
  });

  it('keeps only the definitions the page uses, following references between them', () => {
    const [first, second, third] = extractSvgPages(DOCUMENT_SVG, [
      { page: 0, widthPt: 52, heightPt: 11 },
      { page: 1, widthPt: 52, heightPt: 100 },
      { page: 2, widthPt: 119, heightPt: 42 },
    ]);
    expect(definitionIds(first ?? '')).toEqual(['gA/1']);
    // The clip path is used directly and pulls in the glyph it refers to.
    expect(definitionIds(second ?? '')).toEqual(['gA/1', 'gB+2', 'gC3', 'clip1', 'grad1']);
    expect(definitionIds(third ?? '')).toEqual([]);
  });

  it('keeps the stylesheet and drops the text-selection overlay', () => {
    const [first] = extractSvgPages(DOCUMENT_SVG, [{ page: 0, widthPt: 52, heightPt: 11 }]);
    expect(first).toContain('fill: none');
    expect(first).not.toContain('foreignObject');
    expect(first).not.toContain('tsel');
  });

  it('leaves the input reusable: extracting twice gives the same result', () => {
    const request = [{ page: 1, widthPt: 52, heightPt: 100 }];
    expect(extractSvgPages(DOCUMENT_SVG, request)).toEqual(extractSvgPages(DOCUMENT_SVG, request));
  });

  it('throws for a page the document does not have, and for unreadable input', () => {
    expect(() => extractSvgPages(DOCUMENT_SVG, [{ page: 3, widthPt: 1, heightPt: 1 }])).toThrow(
      /3 pages/,
    );
    expect(() => extractSvgPages('<html></html>', [])).toThrow(/readable SVG/);
  });
});
