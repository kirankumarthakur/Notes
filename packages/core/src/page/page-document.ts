import type * as Y from 'yjs';
import type { Affine } from '../geometry';
import type { AssetHash, ElementId, PageId } from '../ids';
import type {
  ChangeOrigin,
  ReplicatedDocument,
  Unsubscribe,
} from '../replication/replicated-document';
import type { StrokeSamples, StrokeStyle } from '../stroke/stroke';

export type PaperStyle = 'blank' | 'ruled' | 'grid' | 'dots';

export const PAPER_STYLES: readonly PaperStyle[] = ['blank', 'ruled', 'grid', 'dots'];

export const PAGE_SCHEMA_VERSION = 1;

interface ElementBase {
  readonly id: ElementId;
  /** Fractional-index key. Elements paint in ascending `(z, id)` order within their layer. */
  readonly z: string;
}

export interface StrokeElement extends ElementBase {
  readonly kind: 'stroke';
  readonly style: StrokeStyle;
  /** Decoded once and cached; the same object is returned until the stroke is removed. */
  readonly samples: StrokeSamples;
  readonly transform: Affine | null;
}

export interface TextBlockElement extends ElementBase {
  readonly kind: 'text';
  readonly x: number;
  readonly y: number;
  /** Wrapping width in page units. Height is a layout result and is not stored. */
  readonly width: number;
}

export interface ImageElement extends ElementBase {
  readonly kind: 'image';
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly asset: AssetHash;
  readonly mime: string;
}

/** An immutable snapshot of one element. A changed element yields a new snapshot object. */
export type PageElement = StrokeElement | TextBlockElement | ImageElement;
export type ElementKind = PageElement['kind'];

export interface NewStroke {
  readonly style: StrokeStyle;
  readonly samples: StrokeSamples;
  readonly transform?: Affine | null;
}

export interface NewTextBlock {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  /** Initial Markdown source. */
  readonly markdown?: string;
}

export interface NewImage {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly asset: AssetHash;
  readonly mime: string;
}

/** What one transaction changed. Ids appear in at most one of `added`/`updated`/`removed`. */
export interface PageChange {
  readonly origin: ChangeOrigin;
  readonly added: readonly ElementId[];
  /** Elements whose own properties changed (style, transform, frame, z). */
  readonly updated: readonly ElementId[];
  readonly removed: readonly ElementId[];
  /** Text blocks whose Markdown body changed. */
  readonly textEdited: readonly ElementId[];
  readonly paperChanged: boolean;
}

/**
 * One page: a set of elements on a freeform canvas, backed by a CRDT.
 *
 * Every mutating method is one undoable transaction unless called inside {@link transact}, which
 * groups several into one. Methods that take ids ignore ids that do not exist (the element may
 * have been removed concurrently by another replica).
 */
export interface PageDocument extends ReplicatedDocument {
  readonly pageId: PageId;

  // ── Reading ────────────────────────────────────────────────────────────────────────────────
  getElement(id: ElementId): PageElement | undefined;
  /** Every element, in paint order `(z, id)`. */
  listElements(): PageElement[];
  readonly elementCount: number;
  getPaper(): PaperStyle;
  /** The Markdown source of a text block, or `undefined` if there is no such block. */
  getTextMarkdown(id: ElementId): string | undefined;
  /**
   * The live CRDT text of a text block, for binding an editor. This is the one place the CRDT
   * library shows through the interface.
   */
  getTextBody(id: ElementId): Y.Text | undefined;

  // ── Writing ────────────────────────────────────────────────────────────────────────────────
  /** Runs `mutate` as a single transaction: one change event, one undo step, one update. */
  transact(mutate: () => void): void;
  addStroke(stroke: NewStroke): ElementId;
  addStrokes(strokes: readonly NewStroke[]): ElementId[];
  addTextBlock(block: NewTextBlock): ElementId;
  addImage(image: NewImage): ElementId;
  removeElements(ids: Iterable<ElementId>): void;
  /**
   * Moves, scales or rotates elements. Strokes compose `transform` onto their own; text blocks
   * and images map their frame's top-left corner and scale their size by the transform's scale
   * factor (they do not rotate).
   */
  transformElements(ids: Iterable<ElementId>, transform: Affine): void;
  setStrokeStyle(ids: Iterable<ElementId>, style: Partial<Omit<StrokeStyle, 'tool'>>): void;
  setTextBlockFrame(id: ElementId, frame: { x?: number; y?: number; width?: number }): void;
  setImageFrame(
    id: ElementId,
    frame: { x?: number; y?: number; width?: number; height?: number },
  ): void;
  /** Replaces a text block's whole body. Editors bind to {@link getTextBody} instead. */
  setTextMarkdown(id: ElementId, markdown: string): void;
  /**
   * Atomically removes strokes and adds others — how a partial erase and a shape snap are
   * expressed. Added strokes take the paint position of the first removed stroke.
   */
  replaceStrokes(removeIds: Iterable<ElementId>, add: readonly NewStroke[]): ElementId[];
  bringToFront(ids: Iterable<ElementId>): void;
  sendToBack(ids: Iterable<ElementId>): void;
  setPaper(paper: PaperStyle): void;

  // ── History ────────────────────────────────────────────────────────────────────────────────
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  undo(): void;
  redo(): void;
  /** Ends the current undo step so the next edit starts a new one. */
  commitUndoStep(): void;
  /** The shared undo manager, so the text editor's undo joins the page's single history. */
  readonly undoManager: Y.UndoManager;
  onHistoryChange(listener: () => void): Unsubscribe;

  // ── Observing ──────────────────────────────────────────────────────────────────────────────
  onChange(listener: (change: PageChange) => void): Unsubscribe;
}
