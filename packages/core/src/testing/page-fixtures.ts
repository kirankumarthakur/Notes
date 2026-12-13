import * as Y from 'yjs';
import type { AssetHash, ElementId } from '../ids';
import type {
  ImageElement,
  NewImage,
  NewStroke,
  NewTextBlock,
  PageChange,
  PageDocument,
  PageElement,
  StrokeElement,
  TextBlockElement,
} from '../page/page-document';
import type { StrokeStyle } from '../stroke/stroke';
import { strokeSamplesFromPoints } from '../stroke/stroke-samples';

/** Builders and probes shared by the page document's test files. */

export const PEN_STYLE: StrokeStyle = {
  layer: 'over-text',
  brush: 'pen/1',
  color: '#1a1a1aff',
  width: 2,
};

export const HIGHLIGHTER_STYLE: StrokeStyle = {
  layer: 'under-text',
  brush: 'highlighter/1',
  color: '#ffe06680',
  width: 16,
};

export const ASSET_HASH = 'ab'.repeat(32) as AssetHash;

/** A straight pen stroke of `sampleCount` samples starting at (`x`, `y`), 4 units apart. */
export function penStroke(
  options: { x?: number; y?: number; sampleCount?: number; style?: StrokeStyle } = {},
): NewStroke {
  const { x = 0, y = 0, sampleCount = 5, style = PEN_STYLE } = options;
  const points = [];
  for (let index = 0; index < sampleCount; index += 1) {
    points.push({ x: x + index * 4, y, pressure: 0.5, timeMs: index * 8 });
  }
  return { style, samples: strokeSamplesFromPoints(points), input: 'pen', startedAt: 1_000 };
}

export function textBlock(markdown = '', options: Partial<NewTextBlock> = {}): NewTextBlock {
  return { x: 40, y: 40, width: 400, mathSyntax: 'latex', markdown, ...options };
}

export function image(options: Partial<NewImage> = {}): NewImage {
  return {
    x: 0,
    y: 0,
    width: 200,
    height: 100,
    assetHash: ASSET_HASH,
    mime: 'image/png',
    ...options,
  };
}

export function strokeOf(page: PageDocument, id: ElementId): StrokeElement {
  const element = page.getElement(id);
  if (element?.kind !== 'stroke') {
    throw new Error(`Expected ${id} to be a stroke, found ${element?.kind ?? 'nothing'}`);
  }
  return element;
}

export function textBlockOf(page: PageDocument, id: ElementId): TextBlockElement {
  const element = page.getElement(id);
  if (element?.kind !== 'text') {
    throw new Error(`Expected ${id} to be a text block, found ${element?.kind ?? 'nothing'}`);
  }
  return element;
}

export function imageOf(page: PageDocument, id: ElementId): ImageElement {
  const element = page.getElement(id);
  if (element?.kind !== 'image') {
    throw new Error(`Expected ${id} to be an image, found ${element?.kind ?? 'nothing'}`);
  }
  return element;
}

export function idsOf(elements: readonly PageElement[]): ElementId[] {
  return elements.map((element) => element.id);
}

/** Records what a page reports, so a test can assert on exactly what an operation caused. */
export interface PageProbe {
  readonly changes: PageChange[];
  readonly updates: Uint8Array[];
  /** Forgets everything recorded so far. */
  reset(): void;
}

export function probe(page: PageDocument): PageProbe {
  const changes: PageChange[] = [];
  const updates: Uint8Array[] = [];
  page.onChange((change) => changes.push(change));
  page.onLocalUpdate((update) => updates.push(update));
  return {
    changes,
    updates,
    reset() {
      changes.length = 0;
      updates.length = 0;
    },
  };
}

/**
 * Stands in for another program writing to the page's document: runs `write` against a raw Yjs
 * document holding the page's state and returns the update it produced, ready to be applied.
 */
export function foreignUpdate(
  page: PageDocument,
  write: (elements: Y.Map<unknown>, document: Y.Doc) => void,
): Uint8Array {
  const document = new Y.Doc();
  Y.applyUpdateV2(document, page.encodeState());
  const before = Y.encodeStateVector(document);
  document.transact(() => write(document.getMap('elements'), document));
  return Y.encodeStateAsUpdateV2(document, before);
}

/** The page's raw `elements` map as plain data, to check what is really stored. */
export function storedElements(page: PageDocument): Record<string, Record<string, unknown>> {
  const document = new Y.Doc();
  Y.applyUpdateV2(document, page.encodeState());
  return document.getMap('elements').toJSON() as Record<string, Record<string, unknown>>;
}
