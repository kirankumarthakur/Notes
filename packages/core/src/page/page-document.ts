import type { Affine } from '../geometry';
import type { AssetHash, ElementId, PageId } from '../ids';
import type {
  ChangeOrigin,
  ReplicatedDocument,
  Unsubscribe,
} from '../replication/replicated-document';
import type {
  CutInterval,
  Stroke,
  StrokeInput,
  StrokeSamples,
  StrokeStyle,
} from '../stroke/stroke';

export type PaperStyle = 'blank' | 'ruled' | 'grid' | 'dots';

export const PAPER_STYLES: readonly PaperStyle[] = ['blank', 'ruled', 'grid', 'dots'];
export const DEFAULT_PAPER_STYLE: PaperStyle = 'blank';

/** Which typesetter interprets `$…$` and `$$…$$` in a text block. */
export type MathSyntax = 'latex' | 'typst';

export const MATH_SYNTAXES: readonly MathSyntax[] = ['latex', 'typst'];

interface ElementBase {
  readonly id: ElementId;
  /**
   * Fractional-index key. Elements paint in ascending `(order, id)` order within their layer;
   * the layers themselves are fixed (images, under-text ink, text, over-text ink).
   */
  readonly order: string;
}

export interface StrokeElement extends ElementBase, Stroke {
  readonly kind: 'stroke';
  /** Epoch milliseconds of the stroke's first sample. */
  readonly startedAt: number;
}

export interface TextBlockElement extends ElementBase {
  readonly kind: 'text';
  readonly x: number;
  readonly y: number;
  /** Wrapping width in page units. Height is a layout result and is not stored. */
  readonly width: number;
  /** Stamped when the block is created; never reinterpreted by a later settings change. */
  readonly mathSyntax: MathSyntax;
}

export interface ImageElement extends ElementBase {
  readonly kind: 'image';
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly assetHash: AssetHash;
  readonly mime: string;
  /** A locked image is a background: tools neither select, erase nor move it. */
  readonly isLocked: boolean;
}

/** An immutable snapshot of one element. A changed element yields a new snapshot object. */
export type PageElement = StrokeElement | TextBlockElement | ImageElement;
export type ElementKind = PageElement['kind'];

export interface NewStroke {
  readonly style: StrokeStyle;
  readonly samples: StrokeSamples;
  readonly input: StrokeInput;
  /** Epoch milliseconds of the first sample. */
  readonly startedAt: number;
  /** Initial placement; a similarity (translate, rotate, uniform scale, mirror). */
  readonly transform?: Affine | null;
}

export interface NewTextBlock {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly mathSyntax: MathSyntax;
  /** Initial Markdown source. */
  readonly markdown?: string;
}

export interface NewImage {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly assetHash: AssetHash;
  readonly mime: string;
  readonly isLocked?: boolean;
}

/** What one transaction changed. An id appears in at most one of `added`/`updated`/`removed`. */
export interface PageChange {
  readonly origin: ChangeOrigin;
  /**
   * New elements — including one an undo brought back, and one another replica replaced
   * wholesale under the same id, so treat an id already known as "start over with this element".
   * A re-created text block has a new text body, so an editor bound to the old one must re-bind.
   */
  readonly added: readonly ElementId[];
  /** Elements whose own properties changed (style, transform, cuts, frame, order). */
  readonly updated: readonly ElementId[];
  readonly removed: readonly ElementId[];
  /** Text blocks whose Markdown body changed. */
  readonly textEdited: readonly ElementId[];
  readonly paperChanged: boolean;
}

/**
 * Read access to a page, and notification of changes.
 *
 * Only elements this version can read are visible: one with an unknown kind, or a missing or
 * ill-typed property, is skipped (and left untouched in the document). Such an element appears
 * in a change as `added` if another replica later completes it, and as `removed` if a readable
 * element stops being readable.
 */
export interface PageReader {
  readonly pageId: PageId;
  getElement(id: ElementId): PageElement | undefined;
  /**
   * Every element in ascending `(order, id)`, which is paint order within each layer. The same
   * array instance is returned until an element next changes, so it can back
   * `useSyncExternalStore`.
   */
  listElements(): readonly PageElement[];
  readonly elementCount: number;
  getPaper(): PaperStyle;
  /** The Markdown source of a text block, or `undefined` if there is no such block. */
  getTextBlockMarkdown(id: ElementId): string | undefined;
  onChange(listener: (change: PageChange) => void): Unsubscribe;
}

/**
 * Write access to a page.
 *
 * Every method is exactly one undo step — strokes drawn in quick succession never merge — unless
 * called inside {@link PageEditor.transact}, which groups several into one. Methods that take ids
 * ignore ids that do not exist: the element may have been removed concurrently by another
 * replica. A call that would change nothing writes nothing and adds no undo step. Invalid
 * arguments (non-finite numbers, non-positive sizes, a malformed colour or brush, a transform
 * that is not a similarity, samples outside the coordinate range) throw `RangeError` before
 * anything is written. Every method throws `TypeError` once the document has been destroyed.
 */
export interface PageEditor {
  /**
   * Runs `mutate` as a single transaction: one change event, one undo step, one update.
   *
   * Editing methods called inside act on the document as it is at that moment, but the read
   * model (`getElement`, `listElements`, …) keeps showing the page as it was before the
   * transaction until it ends; `bringToFront`, `sendToBack` and `replaceStrokes` position against
   * that earlier state. If `mutate` throws, what it had already written stays written.
   */
  transact(mutate: () => void): void;
  addStroke(stroke: NewStroke): ElementId;
  addStrokes(strokes: readonly NewStroke[]): ElementId[];
  addTextBlock(block: NewTextBlock): ElementId;
  addImage(image: NewImage): ElementId;
  removeElements(ids: Iterable<ElementId>): void;
  /**
   * Moves, scales or rotates elements. Strokes compose `transform` onto their own. Images map
   * their centre and scale their size by the transform's scale factor. Text blocks only move
   * (by how the transform displaces their top-left corner). Nothing but strokes rotates.
   * `transform` must be a similarity: translate, rotate, uniform scale, mirror.
   */
  transformElements(ids: Iterable<ElementId>, transform: Affine): void;
  setStrokeStyle(ids: Iterable<ElementId>, style: Partial<StrokeStyle>): void;
  /**
   * Erases parts of a stroke by adding cut intervals; the samples are never rewritten. If the
   * stroke is then entirely erased it is removed.
   */
  eraseStrokeIntervals(id: ElementId, intervals: readonly CutInterval[]): void;
  /**
   * Atomically removes strokes and adds others in their paint position — how a shape snap is
   * expressed. The new strokes go just above the topmost removed stroke of their layer; ids that
   * are not strokes are ignored.
   */
  replaceStrokes(removeIds: Iterable<ElementId>, add: readonly NewStroke[]): ElementId[];
  setTextBlockFrame(id: ElementId, frame: { x?: number; y?: number; width?: number }): void;
  /** Replaces a text block's whole body. Editors bind to the live text instead. */
  setTextBlockMarkdown(id: ElementId, markdown: string): void;
  setImageFrame(
    id: ElementId,
    frame: { x?: number; y?: number; width?: number; height?: number },
  ): void;
  setImageLocked(id: ElementId, isLocked: boolean): void;
  /** Moves elements to the top of their own layer, keeping their relative order. */
  bringToFront(ids: Iterable<ElementId>): void;
  /** Moves elements to the bottom of their own layer, keeping their relative order. */
  sendToBack(ids: Iterable<ElementId>): void;
  setPaper(paper: PaperStyle): void;
}

/**
 * `applied`: the page changed. `nothing-to-undo`: the stack was empty, or every remaining step
 * had already been overridden by another replica.
 */
export type HistoryOutcome = 'applied' | 'nothing-to-undo';

/** The page's single undo history, shared by ink and text. Only this instance's edits are in it. */
export interface PageHistory {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  undo(): HistoryOutcome;
  redo(): HistoryOutcome;
  /** Ends the current undo step so the next edit starts a new one (typing merges otherwise). */
  commitUndoStep(): void;
  onHistoryChange(listener: () => void): Unsubscribe;
}

/** One page: a set of elements on a freeform canvas, backed by a CRDT. */
export interface PageDocument extends PageReader, PageEditor, PageHistory, ReplicatedDocument {}
