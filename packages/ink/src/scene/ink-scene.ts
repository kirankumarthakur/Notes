import type {
  Affine,
  CutInterval,
  ElementId,
  PageChange,
  PageReader,
  Rect,
  StrokeElement,
  StrokeLayer,
  StrokeStyle,
  Unsubscribe,
} from '@inkleaf/core';
import {
  STROKE_LAYERS,
  affineScaleFactor,
  compareOrderKeys,
  composeAffine,
  isIdentityAffine,
  isSimilarityAffine,
  normalizeCuts,
  unionRects,
} from '@inkleaf/core';
import { brushHalfWidths } from '../geometry/brush';
import { strokeBounds } from '../geometry/stroke-bounds';
import { SpatialGrid } from './spatial-grid';

/**
 * One stroke of the page as the engine works with it: the stroke to paint and hit, and what
 * was derived from it. Immutable; any change to the stroke yields a new object, and whatever
 * the change did not affect is carried over rather than derived again.
 */
export interface SceneStroke {
  readonly id: ElementId;
  /**
   * The stroke as it is painted and hit: the page's stroke with any provisional change applied.
   * Identical to {@link committed} when there is none.
   */
  readonly stroke: StrokeElement;
  /** The stroke exactly as the page has it. */
  readonly committed: StrokeElement;
  /** The layer {@link stroke} paints on. */
  readonly layer: StrokeLayer;
  /** The brush's half-width at each sample, in the samples' own units (before the transform). */
  readonly halfWidths: Float32Array;
  /** The largest half-width of the stroke as painted, in page units. */
  readonly maxHalfWidth: number;
  /**
   * A page rectangle containing everything the stroke paints, or `null` when it paints
   * nothing: erased completely, or hidden provisionally.
   */
  readonly bounds: Rect | null;
  /** True while a provisional change hides the stroke. */
  readonly isHidden: boolean;
  /**
   * Identifies the stroke's shape in its own space. It changes when the samples, the
   * half-widths or the cuts change — and, for a stroke whose transform is not a similarity,
   * when the transform changes, because such a stroke has no shape apart from its placement.
   * Moving, rotating, uniformly scaling or recolouring a stroke keeps it, so anything cached
   * against it (a path) stays valid.
   */
  readonly shapeRevision: number;
}

/**
 * A change a tool is previewing on one stroke before committing it to the page.
 * See {@link InkScene} for how each part is set.
 */
export interface ProvisionalChange {
  readonly isHidden: boolean;
  /** Cuts in addition to the stroke's own, in its sample-parameter space. */
  readonly cuts: readonly CutInterval[];
  /** Applied after the stroke's own transform, in page space. */
  readonly transform: Affine | null;
  /** Style properties that replace the stroke's own. */
  readonly style: Partial<StrokeStyle> | null;
}

/** A page rectangle of one ink layer whose painting is out of date. */
export interface SceneDamage {
  readonly layer: StrokeLayer;
  readonly rect: Rect;
}

/** What one batch of changes did to the scene. */
export interface SceneChange {
  /** Where the committed layers must be repainted: the old and new bounds of what changed. */
  readonly damage: readonly SceneDamage[];
  /** Strokes that are new or different. */
  readonly changed: readonly ElementId[];
  /** Strokes that are no longer on the page. */
  readonly removed: readonly ElementId[];
  /** True when only the provisional overlay changed; the page is as it was. */
  readonly isProvisional: boolean;
}

const LAYER_RANK: Readonly<Record<StrokeLayer, number>> = { 'under-text': 0, 'over-text': 1 };

/**
 * Paint order of two strokes: the under-text layer before the over-text layer, then ascending
 * `(order, id)` as the format prescribes. The later stroke is the one on top.
 */
export function compareScenePaintOrder(first: SceneStroke, second: SceneStroke): number {
  return (
    LAYER_RANK[first.layer] - LAYER_RANK[second.layer] ||
    compareOrderKeys(first.stroke.order, second.stroke.order) ||
    compareOrderKeys(first.id, second.id)
  );
}

const NO_PROVISIONAL_CHANGE: ProvisionalChange = {
  isHidden: false,
  cuts: [],
  transform: null,
  style: null,
};

interface SceneEntry {
  readonly current: SceneStroke;
  /** The provisional change `current` was derived with, by identity. */
  readonly provisional: ProvisionalChange | undefined;
  /** Largest brush half-width in the samples' units, valid for `current.halfWidths`. */
  readonly localMaxHalfWidth: number;
}

interface ChangeBatch {
  readonly damage: SceneDamage[];
  readonly changed: ElementId[];
  readonly removed: ElementId[];
}

function areCutsEqual(first: readonly CutInterval[], second: readonly CutInterval[]): boolean {
  if (first === second) {
    return true;
  }
  if (first.length !== second.length) {
    return false;
  }
  return first.every((cut, index) => {
    const other = second[index];
    return other !== undefined && cut.from === other.from && cut.to === other.to;
  });
}

function areTransformsEqual(first: Affine | null, second: Affine | null): boolean {
  if (first === second) {
    return true;
  }
  if (first === null || second === null) {
    return false;
  }
  return first.every((value, index) => value === second[index]);
}

function isEmptyChange(change: ProvisionalChange): boolean {
  return (
    !change.isHidden &&
    change.cuts.length === 0 &&
    change.transform === null &&
    change.style === null
  );
}

function largestOf(values: Float32Array): number {
  let largest = 0;
  for (const value of values) {
    if (value > largest) {
      largest = value;
    }
  }
  return largest;
}

/** The stroke a provisional change shows in place of the committed one. */
function applyProvisionalChange(
  committed: StrokeElement,
  change: ProvisionalChange | undefined,
): StrokeElement {
  // An identity transform is stored as none, so that "placed nowhere special" has one spelling.
  const ownTransform =
    committed.transform !== null && isIdentityAffine(committed.transform)
      ? null
      : committed.transform;
  if (change === undefined) {
    return ownTransform === committed.transform ? committed : { ...committed, transform: null };
  }
  let transform = ownTransform;
  if (change.transform !== null) {
    transform =
      ownTransform === null ? change.transform : composeAffine(change.transform, ownTransform);
    if (isIdentityAffine(transform)) {
      transform = null;
    }
  }
  return {
    ...committed,
    style: change.style === null ? committed.style : { ...committed.style, ...change.style },
    cuts:
      change.cuts.length === 0
        ? committed.cuts
        : normalizeCuts([...committed.cuts, ...change.cuts], committed.samples.count),
    transform,
  };
}

/**
 * The page's strokes, mirrored with what painting and hit-testing need: bounds, brush
 * half-widths, layer and a place in a spatial grid. It follows the page through
 * `PageReader.onChange`, applies each change incrementally and reports the page rectangles
 * that must be repainted.
 *
 * **Provisional changes.** While a gesture is in progress a tool previews its effect here
 * instead of writing to the page: strokes can be hidden (stroke eraser), cut (precise eraser),
 * transformed (lasso move, scale, rotate) or restyled. The scene then presents those strokes as
 * they would be after the commit — to the renderers and to hit-testing alike — and the page is
 * untouched. On lift the tool writes one transaction and calls {@link clearProvisional}; both
 * happen before the next frame, so nothing flickers in either order.
 *
 * Only strokes are mirrored. Text blocks and images, locked or not, never appear here.
 */
export class InkScene {
  private readonly entries = new Map<ElementId, SceneEntry>();
  private readonly grids: Readonly<Record<StrokeLayer, SpatialGrid<ElementId>>> = {
    'under-text': new SpatialGrid<ElementId>(),
    'over-text': new SpatialGrid<ElementId>(),
  };
  private readonly provisional = new Map<ElementId, ProvisionalChange>();
  private readonly listeners = new Set<(change: SceneChange) => void>();
  private readonly unsubscribeFromPage: Unsubscribe;
  private lastShapeRevision = 0;
  private isDestroyed = false;

  constructor(private readonly page: PageReader) {
    for (const element of page.listElements()) {
      if (element.kind === 'stroke') {
        this.store(this.derive(element, undefined, undefined));
      }
    }
    this.unsubscribeFromPage = page.onChange((change) => {
      this.applyPageChange(change);
    });
  }

  /** Number of strokes on the page, visible or not. */
  get strokeCount(): number {
    return this.entries.size;
  }

  /** True while any stroke has a provisional change. */
  get hasProvisionalChanges(): boolean {
    return this.provisional.size > 0;
  }

  getStroke(id: ElementId): SceneStroke | undefined {
    return this.entries.get(id)?.current;
  }

  /** Every stroke, in no particular order, including those that paint nothing. */
  *strokes(): IterableIterator<SceneStroke> {
    for (const entry of this.entries.values()) {
      yield entry.current;
    }
  }

  /**
   * The visible strokes whose bounds touch `rect`, in paint order (see
   * {@link compareScenePaintOrder}). Bounds are conservative: confirm against exact geometry
   * where it matters.
   *
   * @param layer - restrict the answer to one layer.
   */
  strokesInRect(rect: Rect, layer?: StrokeLayer): SceneStroke[] {
    const found: SceneStroke[] = [];
    for (const gridLayer of layer === undefined ? STROKE_LAYERS : [layer]) {
      for (const id of this.grids[gridLayer].query(rect)) {
        const entry = this.entries.get(id);
        if (entry !== undefined) {
          found.push(entry.current);
        }
      }
    }
    return found.sort(compareScenePaintOrder);
  }

  /**
   * The smallest rectangle containing all visible ink, or `null` when there is none.
   *
   * @param layer - restrict the answer to one layer.
   */
  inkBounds(layer?: StrokeLayer): Rect | null {
    let bounds: Rect | null = null;
    for (const { current } of this.entries.values()) {
      if (current.bounds !== null && (layer === undefined || current.layer === layer)) {
        bounds = bounds === null ? current.bounds : unionRects(bounds, current.bounds);
      }
    }
    return bounds;
  }

  /** Subscribes to changes of the scene, whether from the page or from provisional changes. */
  onChange(listener: (change: SceneChange) => void): Unsubscribe {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** The provisional change on a stroke, if it has one. */
  provisionalChangeOf(id: ElementId): ProvisionalChange | undefined {
    return this.provisional.get(id);
  }

  /** The ids of every stroke with a provisional change. */
  provisionalIds(): ElementId[] {
    return [...this.provisional.keys()];
  }

  /** Hides strokes until the provisional change is cleared: the stroke eraser's preview. */
  hideProvisionally(ids: Iterable<ElementId>): void {
    this.changeProvisionally(ids, (change) =>
      change.isHidden ? change : { ...change, isHidden: true },
    );
  }

  /**
   * Adds cuts to a stroke's provisional change: the precise eraser's preview. The intervals
   * are in the stroke's sample-parameter space and accumulate over calls; they need not be
   * normalised.
   */
  addProvisionalCuts(id: ElementId, cuts: readonly CutInterval[]): void {
    if (cuts.length === 0) {
      return;
    }
    this.changeProvisionally([id], (change) => ({ ...change, cuts: [...change.cuts, ...cuts] }));
  }

  /**
   * Shows strokes as if `transform` had been applied on top of their own: the lasso's preview
   * of a move, scale or rotation. Replaces any earlier provisional transform of those strokes;
   * `null` removes it.
   */
  setProvisionalTransform(ids: Iterable<ElementId>, transform: Affine | null): void {
    this.changeProvisionally(ids, (change) =>
      areTransformsEqual(change.transform, transform) ? change : { ...change, transform },
    );
  }

  /**
   * Shows strokes with some style properties replaced: the preview of a recolour or restyle.
   * Replaces any earlier provisional style of those strokes; `null` removes it.
   */
  setProvisionalStyle(ids: Iterable<ElementId>, style: Partial<StrokeStyle> | null): void {
    this.changeProvisionally(ids, (change) => ({ ...change, style }));
  }

  /**
   * Drops provisional changes — all of them, or those of the given strokes — so the scene
   * shows the page as it is.
   */
  clearProvisional(ids?: Iterable<ElementId>): void {
    const cleared = ids === undefined ? [...this.provisional.keys()] : [...ids];
    const batch = this.createBatch();
    for (const id of cleared) {
      if (this.provisional.delete(id)) {
        this.refresh(id, batch);
      }
    }
    this.emit(batch, true);
  }

  /** Stops following the page and releases everything. The scene is empty afterwards. */
  destroy(): void {
    if (this.isDestroyed) {
      return;
    }
    this.isDestroyed = true;
    this.unsubscribeFromPage();
    this.listeners.clear();
    this.entries.clear();
    this.provisional.clear();
    for (const layer of STROKE_LAYERS) {
      this.grids[layer].clear();
    }
  }

  private changeProvisionally(
    ids: Iterable<ElementId>,
    update: (change: ProvisionalChange) => ProvisionalChange,
  ): void {
    if (this.isDestroyed) {
      return;
    }
    const batch = this.createBatch();
    for (const id of ids) {
      const previous = this.provisional.get(id);
      const next = update(previous ?? NO_PROVISIONAL_CHANGE);
      if (next === (previous ?? NO_PROVISIONAL_CHANGE)) {
        continue;
      }
      if (isEmptyChange(next)) {
        this.provisional.delete(id);
      } else {
        this.provisional.set(id, next);
      }
      this.refresh(id, batch);
    }
    this.emit(batch, true);
  }

  private applyPageChange(change: PageChange): void {
    const batch = this.createBatch();
    for (const ids of [change.removed, change.added, change.updated]) {
      for (const id of ids) {
        this.refresh(id, batch);
      }
    }
    this.emit(batch, false);
  }

  private createBatch(): ChangeBatch {
    return { damage: [], changed: [], removed: [] };
  }

  private emit(batch: ChangeBatch, isProvisional: boolean): void {
    if (batch.changed.length === 0 && batch.removed.length === 0) {
      return;
    }
    const change: SceneChange = { ...batch, isProvisional };
    for (const listener of [...this.listeners]) {
      listener(change);
    }
  }

  /**
   * Brings one stroke in line with the page and the provisional changes. The page is asked
   * rather than the change event trusted, so an id reported as added, updated or removed is
   * handled the same way: whatever the page says now is what the scene holds.
   */
  private refresh(id: ElementId, batch: ChangeBatch): void {
    const element = this.page.getElement(id);
    const previous = this.entries.get(id);
    if (element === undefined || element.kind !== 'stroke') {
      if (previous !== undefined) {
        this.entries.delete(id);
        this.grids[previous.current.layer].remove(id);
        this.addDamage(batch, previous.current);
        batch.removed.push(id);
      }
      return;
    }
    const next = this.derive(element, this.provisional.get(id), previous);
    if (next === previous) {
      return;
    }
    if (previous !== undefined) {
      if (previous.current.layer !== next.current.layer || next.current.bounds === null) {
        this.grids[previous.current.layer].remove(id);
      }
      this.addDamage(batch, previous.current);
    }
    this.store(next);
    this.addDamage(batch, next.current);
    batch.changed.push(id);
  }

  private store(entry: SceneEntry): void {
    const { id, layer, bounds } = entry.current;
    this.entries.set(id, entry);
    if (bounds !== null) {
      this.grids[layer].insert(id, bounds);
    }
  }

  private addDamage(batch: ChangeBatch, stroke: SceneStroke): void {
    if (stroke.bounds !== null) {
      batch.damage.push({ layer: stroke.layer, rect: stroke.bounds });
    }
  }

  /**
   * Derives a stroke's scene entry, reusing from `previous` everything its inputs still match:
   * half-widths while samples, brush, width and input device are the same; bounds while the
   * shape and its placement are the same.
   */
  private derive(
    committed: StrokeElement,
    provisional: ProvisionalChange | undefined,
    previous: SceneEntry | undefined,
  ): SceneEntry {
    if (
      previous !== undefined &&
      previous.current.committed === committed &&
      previous.provisional === provisional
    ) {
      return previous;
    }
    const stroke = applyProvisionalChange(committed, provisional);
    const before = previous?.current;
    const isHidden = provisional?.isHidden ?? false;

    const hasSameWidths =
      before !== undefined &&
      before.stroke.samples === stroke.samples &&
      before.stroke.style.brush === stroke.style.brush &&
      before.stroke.style.width === stroke.style.width &&
      before.stroke.input === stroke.input;
    const halfWidths = hasSameWidths
      ? before.halfWidths
      : brushHalfWidths(stroke.style.brush, stroke.samples, stroke.style.width, stroke.input);
    const localMaxHalfWidth =
      previous !== undefined && hasSameWidths ? previous.localMaxHalfWidth : largestOf(halfWidths);

    const hasSameCuts = before !== undefined && areCutsEqual(before.stroke.cuts, stroke.cuts);
    const hasSameTransform =
      before !== undefined && areTransformsEqual(before.stroke.transform, stroke.transform);
    const isPlacedBySimilarity = stroke.transform === null || isSimilarityAffine(stroke.transform);
    const wasPlacedBySimilarity =
      before !== undefined &&
      (before.stroke.transform === null || isSimilarityAffine(before.stroke.transform));
    const hasSameShape =
      before !== undefined &&
      hasSameWidths &&
      hasSameCuts &&
      (hasSameTransform || (isPlacedBySimilarity && wasPlacedBySimilarity));

    let shapeRevision: number;
    if (before !== undefined && hasSameShape) {
      shapeRevision = before.shapeRevision;
    } else {
      this.lastShapeRevision += 1;
      shapeRevision = this.lastShapeRevision;
    }

    let bounds: Rect | null;
    if (isHidden) {
      bounds = null;
    } else if (
      before !== undefined &&
      hasSameShape &&
      hasSameTransform &&
      before.isHidden === isHidden
    ) {
      bounds = before.bounds;
    } else {
      bounds = strokeBounds(stroke, halfWidths);
    }

    const scale = stroke.transform === null ? 1 : affineScaleFactor(stroke.transform);
    return {
      current: {
        id: committed.id,
        stroke,
        committed,
        layer: stroke.style.layer,
        halfWidths,
        maxHalfWidth: localMaxHalfWidth * scale,
        bounds,
        isHidden,
        shapeRevision,
      },
      provisional,
      localMaxHalfWidth,
    };
  }
}
