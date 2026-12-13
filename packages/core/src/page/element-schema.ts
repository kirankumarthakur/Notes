import type { PageElement } from './page-document';

/**
 * Names used in the persisted page document (format specification §4.1). They are part of the
 * format: changing one makes existing notebooks unreadable.
 */

/** Root-level shared types of a page document. */
export const PAGE_ROOT = {
  elements: 'elements',
  meta: 'meta',
} as const;

export const META_KEY = {
  paper: 'paper',
} as const;

export const ELEMENT_KEY = {
  kind: 'kind',
  order: 'order',
  // stroke
  layer: 'layer',
  brush: 'brush',
  color: 'color',
  width: 'width',
  samples: 'samples',
  input: 'input',
  startedAt: 'startedAt',
  transform: 'transform',
  cuts: 'cuts',
  // text block and image frames (`width` is shared with strokes)
  x: 'x',
  y: 'y',
  height: 'height',
  // text block
  body: 'body',
  mathSyntax: 'mathSyntax',
  // image
  assetHash: 'assetHash',
  mime: 'mime',
  locked: 'locked',
} as const;

/** `#rrggbbaa`. Stored lowercase; read in either case. */
export const COLOR_PATTERN = /^#[0-9a-f]{8}$/i;

/**
 * The fixed stacking of a page, bottom to top (above the paper). `order` keys are only compared
 * between elements of the same layer.
 */
export type PageLayer = 'image' | 'under-text' | 'text' | 'over-text';

export function layerOf(element: PageElement): PageLayer {
  switch (element.kind) {
    case 'image':
      return 'image';
    case 'text':
      return 'text';
    case 'stroke':
      return element.style.layer;
  }
}

/** Paint order within a layer: ascending `(order, id)`, compared by code unit on every replica. */
export function comparePaintOrder(first: PageElement, second: PageElement): number {
  if (first.order !== second.order) {
    return first.order < second.order ? -1 : 1;
  }
  return first.id < second.id ? -1 : first.id > second.id ? 1 : 0;
}
