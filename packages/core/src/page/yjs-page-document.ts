import * as Y from 'yjs';
import { orderAfter, ordersBetween } from '../fractional-order';
import type { Affine } from '../geometry';
import {
  IDENTITY_AFFINE,
  affineScaleFactor,
  applyAffine,
  composeAffine,
  isIdentityAffine,
} from '../geometry';
import type { ElementId, PageId } from '../ids';
import { createElementId, createPageId, createRandomToken, isIdString } from '../ids';
import { notifyListeners } from '../replication/notify-listeners';
import type { Unsubscribe, UpdateBatch } from '../replication/replicated-document';
import {
  LOCAL_ORIGIN,
  YjsReplication,
  changeOriginOf,
  createYjsDocument,
} from '../replication/yjs-replication';
import { isFullyCut, normalizeCuts } from '../stroke/cuts';
import type { CutInterval, StrokeLayer, StrokeSamples, StrokeStyle } from '../stroke/stroke';
import { decodeStrokeSamples, encodeStrokeSamples } from '../stroke/stroke-codec';
import type { YjsTextBinding } from '../yjs-binding';
import { readElement, textBodyOf } from './element-reader';
import type { PageLayer } from './element-schema';
import { ELEMENT_KEY, META_KEY, PAGE_ROOT, comparePaintOrder, layerOf } from './element-schema';
import { collectElementTouches } from './element-touches';
import {
  assertCutIntervals,
  assertFinite,
  assertNewImage,
  assertNewStroke,
  assertNewTextBlock,
  assertPaperStyle,
  assertPositive,
  assertSimilarityTransform,
  assertStrokeStyle,
} from './element-validation';
import type {
  HistoryOutcome,
  NewImage,
  NewStroke,
  NewTextBlock,
  PageChange,
  PageDocument,
  PageElement,
  PaperStyle,
} from './page-document';
import { DEFAULT_PAPER_STYLE, PAPER_STYLES } from './page-document';
import { textReplacement } from './text-replacement';

/** Consecutive keystrokes closer together than this merge into one undo step. */
const UNDO_CAPTURE_TIMEOUT_MS = 500;
/** Cut ids only need to be unique within one stroke. */
const CUT_ID_LENGTH = 8;

/** An element as it is in the document right now, with the map that holds it. */
interface LiveElement<Element extends PageElement = PageElement> {
  readonly map: Y.Map<unknown>;
  readonly element: Element;
}

/** A stroke whose arguments have been checked and whose samples are already encoded. */
interface PreparedStroke {
  readonly stroke: NewStroke;
  readonly sampleBytes: Uint8Array;
}

interface PendingChange {
  readonly added: ElementId[];
  readonly updated: ElementId[];
  readonly removed: ElementId[];
  readonly textEdited: ElementId[];
  paperChanged: boolean;
}

/** Connects a page document to its text binding without widening `PageDocument`. */
const textBindings = new WeakMap<object, YjsTextBinding>();

function isLive<Kind extends PageElement['kind']>(
  live: LiveElement | undefined,
  kind: Kind,
): live is LiveElement<Extract<PageElement, { kind: Kind }>> {
  return live !== undefined && live.element.kind === kind;
}

function prepareStroke(stroke: NewStroke): PreparedStroke {
  assertNewStroke(stroke);
  return { stroke, sampleBytes: encodeStrokeSamples(stroke.samples) };
}

function strokeMap({ stroke, sampleBytes }: PreparedStroke, order: string): Y.Map<unknown> {
  const { style, transform } = stroke;
  const entries: [string, unknown][] = [
    [ELEMENT_KEY.kind, 'stroke'],
    [ELEMENT_KEY.order, order],
    [ELEMENT_KEY.layer, style.layer],
    [ELEMENT_KEY.brush, style.brush],
    [ELEMENT_KEY.color, style.color.toLowerCase()],
    [ELEMENT_KEY.width, style.width],
    [ELEMENT_KEY.samples, sampleBytes],
    [ELEMENT_KEY.input, stroke.input],
    [ELEMENT_KEY.startedAt, stroke.startedAt],
    // Created with the stroke, not on first erase: two replicas that each created it on their
    // first erase would have one map win and the other replica's cuts vanish with the loser.
    [ELEMENT_KEY.cuts, new Y.Map<unknown>()],
  ];
  if (transform !== undefined && transform !== null && !isIdentityAffine(transform)) {
    entries.push([ELEMENT_KEY.transform, [...transform]]);
  }
  return new Y.Map<unknown>(entries);
}

/** Writes a key only when the value differs, so an unchanged property costs no update. */
function setIfChanged(map: Y.Map<unknown>, key: string, value: string | number | boolean): void {
  if (map.get(key) !== value) {
    map.set(key, value);
  }
}

class YjsPageDocument implements PageDocument {
  readonly pageId: PageId;

  private readonly document = createYjsDocument();
  private readonly elements = this.document.getMap<unknown>(PAGE_ROOT.elements);
  private readonly meta = this.document.getMap<unknown>(PAGE_ROOT.meta);
  private readonly replication = new YjsReplication(this.document);
  private readonly undoManager: Y.UndoManager;

  /** Every readable element, kept current by the deep observer. */
  private readonly snapshots = new Map<ElementId, PageElement>();
  /**
   * Decoded samples by the stored bytes they came from. A stroke's samples never change, and Yjs
   * hands back the same byte array for as long as the stroke exists (and again when an undo
   * re-creates it), so moving, restyling or erasing strokes decodes nothing.
   */
  private readonly decodedSamples = new WeakMap<Uint8Array, StrokeSamples | null>();
  /** Ids in paint order; dropped when an element is added, removed or reordered. */
  private paintOrder: ElementId[] | null = null;
  /** What `listElements` returned last; dropped when any snapshot changes. */
  private elementList: readonly PageElement[] | null = null;
  /** Greatest order key per layer; dropped when any snapshot changes. */
  private layerMaxima: Map<PageLayer, string> | null = null;
  private paper: PaperStyle = DEFAULT_PAPER_STYLE;

  private pendingChange: PendingChange | null = null;
  private readonly changeListeners = new Set<(change: PageChange) => void>();
  private readonly historyListeners = new Set<() => void>();
  private reportedCanUndo = false;
  private reportedCanRedo = false;
  private isDestroyed = false;

  constructor(pageId: PageId) {
    if (!isIdString(pageId)) {
      throw new RangeError(`Not a valid page id: ${JSON.stringify(pageId)}`);
    }
    this.pageId = pageId;

    // Listeners run in registration order, so these two bracket the undo manager's own: every
    // API mutation is cut off from the step before it and from the step after it, wherever the
    // transaction was started from. Only the editor binding's keystrokes merge by time.
    this.document.on('afterTransaction', this.endUndoStepOfLocalTransaction);
    this.undoManager = new Y.UndoManager([this.elements, this.meta], {
      trackedOrigins: new Set([LOCAL_ORIGIN]),
      captureTimeout: UNDO_CAPTURE_TIMEOUT_MS,
      ignoreRemoteMapChanges: true,
    });
    this.document.on('afterTransaction', this.finishTransaction);
    this.elements.observeDeep(this.handleElementEvents);
    this.meta.observe(this.handleMetaEvent);

    textBindings.set(this, {
      textBody: (id) => this.liveTextBody(id),
      undoManager: this.undoManager,
    });
  }

  // ── PageReader ─────────────────────────────────────────────────────────────────────────────

  getElement(id: ElementId): PageElement | undefined {
    return this.snapshots.get(id);
  }

  listElements(): readonly PageElement[] {
    if (this.elementList === null) {
      if (this.paintOrder === null) {
        this.paintOrder = [...this.snapshots.values()]
          .sort(comparePaintOrder)
          .map((element) => element.id);
      }
      const elements: PageElement[] = [];
      for (const id of this.paintOrder) {
        const element = this.snapshots.get(id);
        if (element !== undefined) {
          elements.push(element);
        }
      }
      this.elementList = elements;
    }
    return this.elementList;
  }

  get elementCount(): number {
    return this.snapshots.size;
  }

  getPaper(): PaperStyle {
    return this.paper;
  }

  getTextBlockMarkdown(id: ElementId): string | undefined {
    return this.liveTextBody(id)?.toString();
  }

  onChange(listener: (change: PageChange) => void): Unsubscribe {
    const subscription = (change: PageChange): void => listener(change);
    this.changeListeners.add(subscription);
    return () => {
      this.changeListeners.delete(subscription);
    };
  }

  // ── PageEditor ─────────────────────────────────────────────────────────────────────────────

  transact(mutate: () => void): void {
    this.mutate(mutate);
  }

  addStroke(stroke: NewStroke): ElementId {
    const prepared = prepareStroke(stroke);
    const order = this.nextOrderIn(stroke.style.layer);
    const id = createElementId();
    this.mutate(() => {
      this.elements.set(id, strokeMap(prepared, order));
    });
    return id;
  }

  addStrokes(strokes: readonly NewStroke[]): ElementId[] {
    const prepared = strokes.map(prepareStroke);
    const orders = prepared.map(({ stroke }) => this.nextOrderIn(stroke.style.layer));
    return this.insertStrokes(prepared, orders, []);
  }

  addTextBlock(block: NewTextBlock): ElementId {
    assertNewTextBlock(block);
    const id = createElementId();
    const order = this.nextOrderIn('text');
    this.mutate(() => {
      this.elements.set(
        id,
        new Y.Map<unknown>([
          [ELEMENT_KEY.kind, 'text'],
          [ELEMENT_KEY.order, order],
          [ELEMENT_KEY.x, block.x],
          [ELEMENT_KEY.y, block.y],
          [ELEMENT_KEY.width, block.width],
          [ELEMENT_KEY.mathSyntax, block.mathSyntax],
          [ELEMENT_KEY.body, new Y.Text(block.markdown ?? '')],
        ]),
      );
    });
    return id;
  }

  addImage(image: NewImage): ElementId {
    assertNewImage(image);
    const id = createElementId();
    const order = this.nextOrderIn('image');
    this.mutate(() => {
      const entries: [string, unknown][] = [
        [ELEMENT_KEY.kind, 'image'],
        [ELEMENT_KEY.order, order],
        [ELEMENT_KEY.x, image.x],
        [ELEMENT_KEY.y, image.y],
        [ELEMENT_KEY.width, image.width],
        [ELEMENT_KEY.height, image.height],
        [ELEMENT_KEY.assetHash, image.assetHash],
        [ELEMENT_KEY.mime, image.mime],
      ];
      if (image.isLocked === true) {
        entries.push([ELEMENT_KEY.locked, true]);
      }
      this.elements.set(id, new Y.Map<unknown>(entries));
    });
    return id;
  }

  removeElements(ids: Iterable<ElementId>): void {
    const existing = [...new Set(ids)].filter((id) => this.elements.has(id));
    if (existing.length === 0) {
      return;
    }
    this.mutate(() => {
      for (const id of existing) {
        this.elements.delete(id);
      }
    });
  }

  transformElements(ids: Iterable<ElementId>, transform: Affine): void {
    assertSimilarityTransform(transform);
    const targets = this.liveElements(ids);
    if (targets.length === 0 || isIdentityAffine(transform)) {
      return;
    }
    const scale = affineScaleFactor(transform);
    this.mutate(() => {
      for (const { map, element } of targets) {
        switch (element.kind) {
          case 'stroke':
            map.set(ELEMENT_KEY.transform, [
              ...composeAffine(transform, element.transform ?? IDENTITY_AFFINE),
            ]);
            break;
          case 'image': {
            const width = element.width * scale;
            const height = element.height * scale;
            const center = applyAffine(transform, {
              x: element.x + element.width / 2,
              y: element.y + element.height / 2,
            });
            setIfChanged(map, ELEMENT_KEY.x, center.x - width / 2);
            setIfChanged(map, ELEMENT_KEY.y, center.y - height / 2);
            setIfChanged(map, ELEMENT_KEY.width, width);
            setIfChanged(map, ELEMENT_KEY.height, height);
            break;
          }
          case 'text': {
            const topLeft = applyAffine(transform, { x: element.x, y: element.y });
            setIfChanged(map, ELEMENT_KEY.x, topLeft.x);
            setIfChanged(map, ELEMENT_KEY.y, topLeft.y);
            break;
          }
        }
      }
    });
  }

  setStrokeStyle(ids: Iterable<ElementId>, style: Partial<StrokeStyle>): void {
    assertStrokeStyle(style);
    const changes: [string, string | number][] = [];
    if (style.layer !== undefined) {
      changes.push([ELEMENT_KEY.layer, style.layer]);
    }
    if (style.brush !== undefined) {
      changes.push([ELEMENT_KEY.brush, style.brush]);
    }
    if (style.color !== undefined) {
      changes.push([ELEMENT_KEY.color, style.color.toLowerCase()]);
    }
    if (style.width !== undefined) {
      changes.push([ELEMENT_KEY.width, style.width]);
    }
    const targets = this.liveElements(ids).filter(
      ({ map, element }) =>
        element.kind === 'stroke' && changes.some(([key, value]) => map.get(key) !== value),
    );
    if (targets.length === 0) {
      return;
    }
    this.mutate(() => {
      for (const { map } of targets) {
        for (const [key, value] of changes) {
          setIfChanged(map, key, value);
        }
      }
    });
  }

  eraseStrokeIntervals(id: ElementId, intervals: readonly CutInterval[]): void {
    assertCutIntervals(intervals);
    const live = this.liveElement(id);
    if (!isLive(live, 'stroke')) {
      return;
    }
    const { map, element } = live;
    const sampleCount = element.samples.count;
    // Each interval is brought into range on its own, so what is stored is what was erased.
    const additions = intervals.flatMap((interval) => normalizeCuts([interval], sampleCount));
    if (additions.length === 0) {
      return;
    }
    const isErasedEntirely = isFullyCut(
      sampleCount,
      normalizeCuts([...element.cuts, ...additions], sampleCount),
    );
    this.mutate(() => {
      if (isErasedEntirely) {
        // Nothing is left to show, so the cuts need not be recorded: one undo brings the stroke
        // back exactly as it was.
        this.elements.delete(id);
        return;
      }
      let cuts = map.get(ELEMENT_KEY.cuts);
      if (!(cuts instanceof Y.Map)) {
        // A stroke from a writer that does not create the map up front.
        cuts = new Y.Map<unknown>();
        map.set(ELEMENT_KEY.cuts, cuts);
      }
      for (const { from, to } of additions) {
        (cuts as Y.Map<unknown>).set(createRandomToken(CUT_ID_LENGTH), [from, to]);
      }
    });
  }

  replaceStrokes(removeIds: Iterable<ElementId>, add: readonly NewStroke[]): ElementId[] {
    const prepared = add.map(prepareStroke);
    const removed = this.liveElements(removeIds)
      .filter(({ element }) => element.kind === 'stroke')
      .map(({ element }) => element.id);
    if (removed.length === 0 && prepared.length === 0) {
      return [];
    }
    const orders = this.ordersReplacing(
      new Set(removed),
      prepared.map(({ stroke }) => stroke.style.layer),
    );
    return this.insertStrokes(prepared, orders, removed);
  }

  setTextBlockFrame(id: ElementId, frame: { x?: number; y?: number; width?: number }): void {
    const changes = this.frameChanges(frame);
    const live = this.liveElement(id);
    if (isLive(live, 'text')) {
      this.applyChanges(live.map, changes);
    }
  }

  setTextBlockMarkdown(id: ElementId, markdown: string): void {
    if (typeof markdown !== 'string') {
      throw new TypeError('markdown must be a string');
    }
    const body = this.liveTextBody(id);
    if (body === undefined) {
      return;
    }
    const replacement = textReplacement(body.toString(), markdown);
    if (replacement === null) {
      return;
    }
    this.mutate(() => {
      if (replacement.deleteCount > 0) {
        body.delete(replacement.index, replacement.deleteCount);
      }
      if (replacement.insertedText !== '') {
        body.insert(replacement.index, replacement.insertedText);
      }
    });
  }

  setImageFrame(
    id: ElementId,
    frame: { x?: number; y?: number; width?: number; height?: number },
  ): void {
    const changes = this.frameChanges(frame);
    const live = this.liveElement(id);
    if (isLive(live, 'image')) {
      this.applyChanges(live.map, changes);
    }
  }

  setImageLocked(id: ElementId, isLocked: boolean): void {
    if (typeof isLocked !== 'boolean') {
      throw new TypeError('isLocked must be a boolean');
    }
    const live = this.liveElement(id);
    if (isLive(live, 'image') && live.element.isLocked !== isLocked) {
      this.mutate(() => {
        live.map.set(ELEMENT_KEY.locked, isLocked);
      });
    }
  }

  bringToFront(ids: Iterable<ElementId>): void {
    const selected = new Set(ids);
    const moves: [ElementId, string][] = [];
    for (const [layer, members] of this.elementsByLayer()) {
      const chosen = members.filter((element) => selected.has(element.id));
      const top = members.slice(members.length - chosen.length);
      if (chosen.length === 0 || chosen.every((element, index) => element === top[index])) {
        continue;
      }
      for (const element of chosen) {
        moves.push([element.id, this.nextOrderIn(layer)]);
      }
    }
    this.applyOrders(moves);
  }

  sendToBack(ids: Iterable<ElementId>): void {
    const selected = new Set(ids);
    const moves: [ElementId, string][] = [];
    for (const members of this.elementsByLayer().values()) {
      const chosen = members.filter((element) => selected.has(element.id));
      const bottom = members.slice(0, chosen.length);
      if (chosen.length === 0 || chosen.every((element, index) => element === bottom[index])) {
        continue;
      }
      const lowestOther = members.find((element) => !selected.has(element.id));
      const orders = ordersBetween(null, lowestOther?.order ?? null, chosen.length);
      chosen.forEach((element, index) => {
        moves.push([element.id, orders[index] ?? element.order]);
      });
    }
    this.applyOrders(moves);
  }

  setPaper(paper: PaperStyle): void {
    assertPaperStyle(paper);
    if (this.readPaper() !== paper) {
      this.mutate(() => {
        this.meta.set(META_KEY.paper, paper);
      });
    }
  }

  // ── PageHistory ────────────────────────────────────────────────────────────────────────────

  get canUndo(): boolean {
    return this.undoManager.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.undoManager.redoStack.length > 0;
  }

  undo(): HistoryOutcome {
    this.assertUsable();
    // Yjs skips steps another replica has since overridden; `null` means none was left to apply.
    const outcome = this.undoManager.undo() === null ? 'nothing-to-undo' : 'applied';
    this.reportHistoryChange();
    return outcome;
  }

  redo(): HistoryOutcome {
    this.assertUsable();
    const outcome = this.undoManager.redo() === null ? 'nothing-to-undo' : 'applied';
    this.reportHistoryChange();
    return outcome;
  }

  commitUndoStep(): void {
    this.undoManager.stopCapturing();
  }

  onHistoryChange(listener: () => void): Unsubscribe {
    const subscription = (): void => listener();
    this.historyListeners.add(subscription);
    return () => {
      this.historyListeners.delete(subscription);
    };
  }

  // ── ReplicatedDocument ─────────────────────────────────────────────────────────────────────

  applyUpdateBatches(batches: readonly UpdateBatch[]): void {
    this.replication.applyUpdateBatches(batches);
  }

  onLocalUpdate(listener: (update: Uint8Array) => void): Unsubscribe {
    return this.replication.onLocalUpdate(listener);
  }

  encodeState(): Uint8Array {
    return this.replication.encodeState();
  }

  get hasPendingUpdates(): boolean {
    return this.replication.hasPendingUpdates;
  }

  encodeStateAuthoredIn(updates: readonly Uint8Array[]): Uint8Array {
    return this.replication.encodeStateAuthoredIn(updates);
  }

  isEquivalentTo(updates: readonly Uint8Array[]): boolean {
    return this.replication.isEquivalentTo(updates);
  }

  destroy(): void {
    if (this.isDestroyed) {
      return;
    }
    this.isDestroyed = true;
    this.changeListeners.clear();
    this.historyListeners.clear();
    this.replication.destroy();
    this.undoManager.destroy();
    this.document.destroy();
  }

  // ── Reading the live document ──────────────────────────────────────────────────────────────

  private readonly decodeSamples = (bytes: Uint8Array): StrokeSamples | null => {
    let samples = this.decodedSamples.get(bytes);
    if (samples === undefined) {
      samples = decodeStrokeSamples(bytes);
      this.decodedSamples.set(bytes, samples);
    }
    return samples;
  };

  /**
   * The element as stored right now. Mutations read through this rather than the snapshots,
   * which inside a transaction still show the page as it was before the transaction began.
   */
  private liveElement(id: ElementId): LiveElement | undefined {
    const map = this.elements.get(id);
    const element = readElement(id, map, this.decodeSamples);
    return element === undefined ? undefined : { map: map as Y.Map<unknown>, element };
  }

  private liveElements(ids: Iterable<ElementId>): LiveElement[] {
    const targets: LiveElement[] = [];
    for (const id of new Set(ids)) {
      const live = this.liveElement(id);
      if (live !== undefined) {
        targets.push(live);
      }
    }
    return targets;
  }

  private liveTextBody(id: ElementId): Y.Text | undefined {
    const live = this.liveElement(id);
    return isLive(live, 'text') ? textBodyOf(live.map) : undefined;
  }

  private readPaper(): PaperStyle {
    const stored = this.meta.get(META_KEY.paper);
    return PAPER_STYLES.find((style) => style === stored) ?? DEFAULT_PAPER_STYLE;
  }

  private elementsByLayer(): Map<PageLayer, PageElement[]> {
    const byLayer = new Map<PageLayer, PageElement[]>();
    for (const element of this.listElements()) {
      const layer = layerOf(element);
      const members = byLayer.get(layer);
      if (members === undefined) {
        byLayer.set(layer, [element]);
      } else {
        members.push(element);
      }
    }
    return byLayer;
  }

  // ── Order keys ─────────────────────────────────────────────────────────────────────────────

  private maximaByLayer(): Map<PageLayer, string> {
    if (this.layerMaxima === null) {
      const maxima = new Map<PageLayer, string>();
      for (const element of this.snapshots.values()) {
        this.raiseMaximum(maxima, layerOf(element), element.order);
      }
      this.layerMaxima = maxima;
    }
    return this.layerMaxima;
  }

  private raiseMaximum(maxima: Map<PageLayer, string>, layer: PageLayer, order: string): void {
    const current = maxima.get(layer);
    if (current === undefined || order > current) {
      maxima.set(layer, order);
    }
  }

  /**
   * A key that puts a new element on top of its layer. The maxima are advanced as keys are handed
   * out, so several elements added in one transaction — before any observer has run — still get
   * ascending keys.
   */
  private nextOrderIn(layer: PageLayer): string {
    const maxima = this.maximaByLayer();
    const order = orderAfter(maxima.get(layer) ?? null);
    maxima.set(layer, order);
    return order;
  }

  /**
   * Keys that put new strokes where the removed ones were: just above the topmost removed stroke
   * of the same layer (and above anything tied with it), below whatever came next. A layer that
   * loses no stroke gets its new strokes on top.
   */
  private ordersReplacing(
    removed: ReadonlySet<ElementId>,
    layers: readonly StrokeLayer[],
  ): string[] {
    const byLayer = this.elementsByLayer();
    const orders: string[] = layers.map(() => '');
    for (const layer of new Set(layers)) {
      const positions = layers.flatMap((candidate, index) => (candidate === layer ? [index] : []));
      const members = byLayer.get(layer) ?? [];
      const anchorIndex = members.findLastIndex((element) => removed.has(element.id));
      const anchor = members[anchorIndex];
      let layerOrders: string[];
      if (anchor === undefined) {
        layerOrders = positions.map(() => this.nextOrderIn(layer));
      } else {
        const successor = members
          .slice(anchorIndex + 1)
          .find((element) => element.order > anchor.order);
        layerOrders = ordersBetween(anchor.order, successor?.order ?? null, positions.length);
        const maxima = this.maximaByLayer();
        for (const order of layerOrders) {
          this.raiseMaximum(maxima, layer, order);
        }
      }
      positions.forEach((position, index) => {
        orders[position] = layerOrders[index] ?? this.nextOrderIn(layer);
      });
    }
    return orders;
  }

  // ── Writing ────────────────────────────────────────────────────────────────────────────────

  private assertUsable(): void {
    if (this.isDestroyed) {
      // An edit made now would reach neither the log nor any listener: it would be lost silently.
      throw new TypeError('The page document has been destroyed');
    }
  }

  private mutate(change: () => void): void {
    this.assertUsable();
    this.document.transact(change, LOCAL_ORIGIN);
  }

  private insertStrokes(
    prepared: readonly PreparedStroke[],
    orders: readonly string[],
    removeIds: readonly ElementId[],
  ): ElementId[] {
    const ids = prepared.map(() => createElementId());
    if (prepared.length === 0 && removeIds.length === 0) {
      return ids;
    }
    this.mutate(() => {
      for (const id of removeIds) {
        this.elements.delete(id);
      }
      prepared.forEach((stroke, index) => {
        const id = ids[index];
        const order = orders[index];
        if (id !== undefined && order !== undefined) {
          this.elements.set(id, strokeMap(stroke, order));
        }
      });
    });
    return ids;
  }

  private frameChanges(frame: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
  }): [string, number][] {
    const changes: [string, number][] = [];
    if (frame.x !== undefined) {
      assertFinite('x', frame.x);
      changes.push([ELEMENT_KEY.x, frame.x]);
    }
    if (frame.y !== undefined) {
      assertFinite('y', frame.y);
      changes.push([ELEMENT_KEY.y, frame.y]);
    }
    if (frame.width !== undefined) {
      assertPositive('width', frame.width);
      changes.push([ELEMENT_KEY.width, frame.width]);
    }
    if (frame.height !== undefined) {
      assertPositive('height', frame.height);
      changes.push([ELEMENT_KEY.height, frame.height]);
    }
    return changes;
  }

  private applyChanges(map: Y.Map<unknown>, changes: readonly [string, number][]): void {
    if (changes.every(([key, value]) => map.get(key) === value)) {
      return;
    }
    this.mutate(() => {
      for (const [key, value] of changes) {
        setIfChanged(map, key, value);
      }
    });
  }

  private applyOrders(moves: readonly [ElementId, string][]): void {
    if (moves.length === 0) {
      return;
    }
    this.mutate(() => {
      for (const [id, order] of moves) {
        const map = this.elements.get(id);
        if (map instanceof Y.Map) {
          map.set(ELEMENT_KEY.order, order);
        }
      }
    });
  }

  // ── Observing ──────────────────────────────────────────────────────────────────────────────

  private pending(): PendingChange {
    this.pendingChange ??= {
      added: [],
      updated: [],
      removed: [],
      textEdited: [],
      paperChanged: false,
    };
    return this.pendingChange;
  }

  private readonly endUndoStepOfLocalTransaction = (transaction: Y.Transaction): void => {
    if (transaction.origin === LOCAL_ORIGIN) {
      this.undoManager.stopCapturing();
    }
  };

  /**
   * Brings the snapshots up to date with one transaction and classifies what it did. Whether an
   * element counts as added, updated or removed depends on whether it was readable before and is
   * readable now — not on which keys were written — so an element a peer completes later shows up
   * as added, and one a peer breaks as removed.
   */
  private readonly handleElementEvents = (events: Y.YEvent<Y.AbstractType<unknown>>[]): void => {
    const change = this.pending();
    let hasOrderChange = false;
    for (const [key, touch] of collectElementTouches(events)) {
      const id = key as ElementId;
      const previous = this.snapshots.get(id);
      if (!touch.isReplaced && !touch.hasPropertyChange) {
        if (previous !== undefined) {
          change.textEdited.push(id);
        }
        continue;
      }
      const next = readElement(id, this.elements.get(id), this.decodeSamples);
      if (next === undefined) {
        if (previous !== undefined) {
          this.snapshots.delete(id);
          change.removed.push(id);
          hasOrderChange = true;
        }
        continue;
      }
      this.snapshots.set(id, next);
      if (previous === undefined || touch.isReplaced) {
        change.added.push(id);
        hasOrderChange = true;
      } else {
        change.updated.push(id);
        if (touch.hasTextEdit) {
          change.textEdited.push(id);
        }
        hasOrderChange ||= previous.order !== next.order;
      }
    }
    if (change.added.length + change.updated.length + change.removed.length > 0) {
      this.elementList = null;
      this.layerMaxima = null;
    }
    if (hasOrderChange) {
      this.paintOrder = null;
    }
  };

  private readonly handleMetaEvent = (): void => {
    const paper = this.readPaper();
    if (paper !== this.paper) {
      this.paper = paper;
      this.pending().paperChanged = true;
    }
  };

  /** Runs after the observers and after the undo manager has recorded the transaction. */
  private readonly finishTransaction = (transaction: Y.Transaction): void => {
    this.endUndoStepOfLocalTransaction(transaction);
    const pending = this.pendingChange;
    this.pendingChange = null;
    if (
      pending !== null &&
      (pending.paperChanged ||
        pending.added.length + pending.updated.length > 0 ||
        pending.removed.length + pending.textEdited.length > 0)
    ) {
      try {
        notifyListeners(this.changeListeners, {
          origin: changeOriginOf(transaction),
          ...pending,
        });
      } finally {
        this.reportHistoryChange();
      }
    } else {
      this.reportHistoryChange();
    }
  };

  private reportHistoryChange(): void {
    const { canUndo, canRedo } = this;
    if (canUndo === this.reportedCanUndo && canRedo === this.reportedCanRedo) {
      return;
    }
    this.reportedCanUndo = canUndo;
    this.reportedCanRedo = canRedo;
    notifyListeners(this.historyListeners, undefined);
  }
}

/**
 * Creates an empty page document. Load it by passing the page's update batches to
 * `applyUpdateBatches`; persist it by appending what `onLocalUpdate` delivers.
 *
 * A page with no updates is a valid, empty, editable page.
 *
 * @param pageId The page this document holds. Defaults to a fresh id, for a page being created.
 * @throws RangeError if `pageId` is not a well-formed id.
 */
export function createPageDocument(pageId: PageId = createPageId()): PageDocument {
  return new YjsPageDocument(pageId);
}

/**
 * The CRDT text binding of a page made by {@link createPageDocument}, or `undefined` for any
 * other object. Reached from outside the package only through `@inkleaf/core/yjs-binding`.
 */
export function findYjsTextBinding(page: unknown): YjsTextBinding | undefined {
  return typeof page === 'object' && page !== null ? textBindings.get(page) : undefined;
}
