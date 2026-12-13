const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';
const PAGE_CLASS = 'typst-page';
const URL_REFERENCE = /url\(\s*["']?#([^)"']+)["']?\s*\)/g;

/** A page of the compiled document to cut out, with its exact size in points. */
export interface SvgPageRequest {
  /** Zero-based page index. */
  readonly page: number;
  readonly widthPt: number;
  readonly heightPt: number;
}

/**
 * Cuts single pages out of the one SVG the Typst renderer produces for a whole document.
 *
 * The renderer stacks the pages as sibling groups and shares one set of definitions (glyph
 * outlines, clip paths, gradients) between them. Each returned SVG is a standalone document
 * holding one page at the origin, the renderer's stylesheets, and only the definitions that page
 * refers to — so a formula's SVG does not carry the glyphs of every other formula in the batch.
 * The text-selection overlay (`foreignObject`) is dropped: the SVG is shown through `<img>`,
 * where it could never be used.
 *
 * Needs a DOM (`DOMParser`, `XMLSerializer`). Returns one SVG per request, in order.
 *
 * @throws Error if the SVG cannot be parsed or lacks a requested page.
 */
export function extractSvgPages(
  documentSvg: string,
  requests: readonly SvgPageRequest[],
): string[] {
  const parsed = new DOMParser().parseFromString(documentSvg, 'image/svg+xml');
  const root = parsed.documentElement;
  if (root.localName !== 'svg' || parsed.getElementsByTagName('parsererror').length > 0) {
    throw new Error('The Typst renderer did not produce a readable SVG');
  }

  const pages: Element[] = [];
  const stylesheets: Element[] = [];
  const definitions = new Map<string, Element>();
  for (const child of root.children) {
    if (child.localName === 'g' && hasClass(child, PAGE_CLASS)) pages.push(child);
    else if (child.localName === 'style') stylesheets.push(child);
    else if (child.localName === 'defs') collectDefinitions(child, definitions);
  }

  const serializer = new XMLSerializer();
  return requests.map((request) => {
    const page = pages[request.page];
    if (page === undefined) {
      throw new Error(
        `The Typst renderer produced ${pages.length} pages, not page ${request.page}`,
      );
    }
    const width = formatLength(request.widthPt);
    const height = formatLength(request.heightPt);
    const svg = parsed.createElementNS(SVG_NAMESPACE, 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('width', width);
    svg.setAttribute('height', height);
    for (const stylesheet of stylesheets) svg.appendChild(stylesheet.cloneNode(true));

    const content = page.cloneNode(true) as Element;
    // The renderer places each page below the previous one; alone, it belongs at the origin.
    content.removeAttribute('transform');
    for (const overlay of [...content.getElementsByTagName('foreignObject')]) overlay.remove();

    const used = referencedDefinitions(content, definitions);
    if (used.length > 0) {
      const defs = parsed.createElementNS(SVG_NAMESPACE, 'defs');
      for (const definition of used) defs.appendChild(definition.cloneNode(true));
      svg.appendChild(defs);
    }
    svg.appendChild(content);
    return serializer.serializeToString(svg);
  });
}

function hasClass(element: Element, className: string): boolean {
  return (element.getAttribute('class') ?? '').split(/\s+/).includes(className);
}

/** Indexes the direct children of a `<defs>` by id; each is one shareable definition. */
function collectDefinitions(defs: Element, definitions: Map<string, Element>): void {
  for (const definition of defs.children) {
    const id = definition.getAttribute('id');
    if (id !== null && !definitions.has(id)) definitions.set(id, definition);
  }
}

/** The definitions `content` needs, including those needed by other definitions, in id order. */
function referencedDefinitions(content: Element, definitions: Map<string, Element>): Element[] {
  const used = new Set<string>();
  const queue: Element[] = [content];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    for (const id of referencedIds(next)) {
      const definition = definitions.get(id);
      if (definition === undefined || used.has(id)) continue;
      used.add(id);
      queue.push(definition);
    }
  }
  // Document order, so the output does not depend on the order references were met in.
  const ordered: Element[] = [];
  for (const [id, definition] of definitions) {
    if (used.has(id)) ordered.push(definition);
  }
  return ordered;
}

function referencedIds(root: Element): Set<string> {
  const ids = new Set<string>();
  const visit = (element: Element): void => {
    for (const attribute of element.attributes) {
      const value = attribute.value;
      if (attribute.localName === 'href') {
        if (value.startsWith('#')) ids.add(value.slice(1));
      } else if (value.includes('url(')) {
        for (const match of value.matchAll(URL_REFERENCE)) {
          if (match[1] !== undefined) ids.add(match[1]);
        }
      }
    }
    for (const child of element.children) visit(child);
  };
  visit(root);
  return ids;
}

function formatLength(points: number): string {
  // Three decimals is the precision the renderer itself writes coordinates with.
  return String(Math.round(points * 1000) / 1000);
}
