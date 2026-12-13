import * as Y from 'yjs';
import { orderForInsertion } from '../fractional-order';
import type { NodeId, PageId } from '../ids';
import { asPageId, createNodeId, createPageId } from '../ids';
import type { MathSyntax, PaperStyle } from '../page/page-document';
import { MATH_SYNTAXES, PAPER_STYLES } from '../page/page-document';
import { notifyListeners } from '../replication/notify-listeners';
import type { Unsubscribe, UpdateBatch } from '../replication/replicated-document';
import {
  LOCAL_ORIGIN,
  YjsReplication,
  changeOriginOf,
  createYjsDocument,
} from '../replication/yjs-replication';
import type {
  IndexChange,
  IndexNode,
  NodeKind,
  NodePlacement,
  NotebookIndex,
  NotebookSettings,
  NotebookTree,
  TreeNode,
} from './notebook-index';
import { DEFAULT_NOTEBOOK_SETTINGS } from './notebook-index';
import type { StoredIndexNode } from './tree-repair';
import { isStoredNode, isTombstone, repairTree } from './tree-repair';

/** Names used in the persisted index document (format specification §4.2). */
const INDEX_ROOT = {
  nodes: 'nodes',
  meta: 'meta',
} as const;

const NODE_KEY = {
  kind: 'kind',
  title: 'title',
  parent: 'parent',
  order: 'order',
  createdAt: 'createdAt',
  trashedAt: 'trashedAt',
  deletedAt: 'deletedAt',
} as const;

/** The stored `parent` of a top-level node. */
const ROOT_PARENT = '';

export interface NotebookIndexOptions {
  /** The clock that stamps `createdAt`, `trashedAt` and `deletedAt`. Defaults to the system's. */
  readonly now?: () => Date;
}

/** Everything read from the document, derived once per change and shared by all the readers. */
interface IndexView {
  readonly tree: NotebookTree;
  readonly nodesById: ReadonlyMap<NodeId, TreeNode>;
  /** Ids of every node that is in the trash, whether trashed itself or through an ancestor. */
  readonly trashedIds: ReadonlySet<NodeId>;
  readonly pages: readonly IndexNode[];
  readonly deletedPageIds: readonly PageId[];
}

function isOneOf<Value extends string>(options: readonly Value[], value: unknown): value is Value {
  return typeof value === 'string' && (options as readonly string[]).includes(value);
}

function assertString(name: string, value: unknown): asserts value is string {
  if (typeof value !== 'string') {
    throw new TypeError(`${name} must be a string, got ${typeof value}`);
  }
}

/** Depth-first, parents before children, without recursion: a hostile tree can be very deep. */
function walkDepthFirst(roots: readonly TreeNode[], visit: (node: TreeNode) => void): void {
  const stack = [...roots].reverse();
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    visit(node);
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      const child = node.children[index];
      if (child !== undefined) {
        stack.push(child);
      }
    }
  }
}

class YjsNotebookIndex implements NotebookIndex {
  private readonly document = createYjsDocument();
  private readonly nodes = this.document.getMap<unknown>(INDEX_ROOT.nodes);
  private readonly meta = this.document.getMap<unknown>(INDEX_ROOT.meta);
  private readonly replication = new YjsReplication(this.document);
  private readonly now: () => Date;

  private view: IndexView | null = null;
  private settings: NotebookSettings | null = null;
  private hasUnreportedChange = false;
  private readonly changeListeners = new Set<(change: IndexChange) => void>();
  private isDestroyed = false;

  constructor(options: NotebookIndexOptions) {
    this.now = options.now ?? (() => new Date());
    this.nodes.observeDeep(() => {
      this.view = null;
      this.hasUnreportedChange = true;
    });
    this.meta.observe(() => {
      this.settings = null;
      this.hasUnreportedChange = true;
    });
    this.document.on('afterTransaction', this.finishTransaction);
  }

  // ── Reading ────────────────────────────────────────────────────────────────────────────────

  getSettings(): NotebookSettings {
    if (this.settings === null) {
      const defaults = DEFAULT_NOTEBOOK_SETTINGS;
      const text = (key: keyof NotebookSettings): string => {
        const stored = this.meta.get(key);
        return typeof stored === 'string' ? stored : defaults[key];
      };
      const defaultPaper = this.meta.get('defaultPaper');
      const defaultMathSyntax = this.meta.get('defaultMathSyntax');
      this.settings = {
        name: text('name'),
        defaultPaper: isOneOf<PaperStyle>(PAPER_STYLES, defaultPaper)
          ? defaultPaper
          : defaults.defaultPaper,
        defaultMathSyntax: isOneOf<MathSyntax>(MATH_SYNTAXES, defaultMathSyntax)
          ? defaultMathSyntax
          : defaults.defaultMathSyntax,
        latexMacros: text('latexMacros'),
        typstPreamble: text('typstPreamble'),
      };
    }
    return this.settings;
  }

  getNode(id: NodeId): IndexNode | undefined {
    return this.currentView().nodesById.get(id);
  }

  getTree(): NotebookTree {
    return this.currentView().tree;
  }

  listPages(): readonly IndexNode[] {
    return this.currentView().pages;
  }

  isKnownNode(id: NodeId): boolean {
    return this.nodes.has(id);
  }

  listDeletedPageIds(): readonly PageId[] {
    return this.currentView().deletedPageIds;
  }

  // ── Writing ────────────────────────────────────────────────────────────────────────────────

  updateSettings(settings: Partial<NotebookSettings>): void {
    const changes: [keyof NotebookSettings, string][] = [];
    for (const key of ['name', 'latexMacros', 'typstPreamble'] as const) {
      const value = settings[key];
      if (value !== undefined) {
        assertString(key, value);
        changes.push([key, value]);
      }
    }
    if (settings.defaultPaper !== undefined) {
      if (!isOneOf(PAPER_STYLES, settings.defaultPaper)) {
        throw new RangeError(`defaultPaper must be one of ${PAPER_STYLES.join(', ')}`);
      }
      changes.push(['defaultPaper', settings.defaultPaper]);
    }
    if (settings.defaultMathSyntax !== undefined) {
      if (!isOneOf(MATH_SYNTAXES, settings.defaultMathSyntax)) {
        throw new RangeError(`defaultMathSyntax must be one of ${MATH_SYNTAXES.join(', ')}`);
      }
      changes.push(['defaultMathSyntax', settings.defaultMathSyntax]);
    }
    const needed = changes.filter(([key, value]) => this.meta.get(key) !== value);
    if (needed.length === 0) {
      return;
    }
    this.mutate(() => {
      for (const [key, value] of needed) {
        this.meta.set(key, value);
      }
    });
  }

  createSection(title: string, placement?: NodePlacement): NodeId {
    return this.createNode(createNodeId(), 'section', title, placement);
  }

  createPage(title: string, placement?: NodePlacement): PageId {
    return this.createNode(createPageId(), 'page', title, placement);
  }

  renameNode(id: NodeId, title: string): void {
    assertString('title', title);
    const map = this.visibleNodeMap(id);
    if (map !== undefined && map.get(NODE_KEY.title) !== title) {
      this.mutate(() => {
        map.set(NODE_KEY.title, title);
      });
    }
  }

  moveNode(id: NodeId, placement: NodePlacement): void {
    const map = this.visibleNodeMap(id);
    if (map === undefined) {
      // Unknown, or deleted for good by another replica: nothing is left to move.
      return;
    }
    const { nodesById } = this.currentView();
    for (
      let ancestor = placement.parentId === null ? undefined : nodesById.get(placement.parentId);
      ancestor !== undefined;
      ancestor = ancestor.parentId === null ? undefined : nodesById.get(ancestor.parentId)
    ) {
      if (ancestor.id === id) {
        throw new RangeError('A node cannot be moved into itself or one of its descendants');
      }
    }
    const { parent, siblingOrders, index, isCurrentPlace } = this.resolvePlacement(placement, id);
    if (isCurrentPlace) {
      return;
    }
    const order = orderForInsertion(siblingOrders, index);
    this.mutate(() => {
      if (map.get(NODE_KEY.parent) !== parent) {
        map.set(NODE_KEY.parent, parent);
      }
      map.set(NODE_KEY.order, order);
    });
  }

  trashNode(id: NodeId): void {
    const map = this.visibleNodeMap(id);
    if (map !== undefined && typeof map.get(NODE_KEY.trashedAt) !== 'string') {
      const trashedAt = this.now().toISOString();
      this.mutate(() => {
        map.set(NODE_KEY.trashedAt, trashedAt);
      });
    }
  }

  restoreNode(id: NodeId): void {
    const map = this.visibleNodeMap(id);
    if (map !== undefined && map.has(NODE_KEY.trashedAt)) {
      this.mutate(() => {
        map.delete(NODE_KEY.trashedAt);
      });
    }
  }

  deleteNodePermanently(id: NodeId): void {
    const { nodesById, trashedIds } = this.currentView();
    const node = nodesById.get(id);
    if (node === undefined) {
      // Unknown or already deleted for good: deleting again changes nothing.
      return;
    }
    if (!trashedIds.has(id)) {
      throw new RangeError('Only a node in the trash can be deleted for good');
    }
    const doomed: Y.Map<unknown>[] = [];
    walkDepthFirst([node], (descendant) => {
      const map = this.nodes.get(descendant.id);
      if (map instanceof Y.Map) {
        doomed.push(map);
      }
    });
    const deletedAt = this.now().toISOString();
    this.mutate(() => {
      for (const map of doomed) {
        // The tombstone stays forever; blanking the title keeps what stays to a few bytes.
        map.set(NODE_KEY.deletedAt, deletedAt);
        map.set(NODE_KEY.title, '');
      }
    });
  }

  // ── Observing ──────────────────────────────────────────────────────────────────────────────

  onChange(listener: (change: IndexChange) => void): Unsubscribe {
    const subscription = (change: IndexChange): void => listener(change);
    this.changeListeners.add(subscription);
    return () => {
      this.changeListeners.delete(subscription);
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
    this.replication.destroy();
    this.document.destroy();
  }

  // ── Internals ──────────────────────────────────────────────────────────────────────────────

  private storedNodes(): StoredIndexNode[] {
    const stored: StoredIndexNode[] = [];
    for (const [id, value] of this.nodes.entries()) {
      if (value instanceof Y.Map) {
        const map = value as Y.Map<unknown>;
        stored.push({
          id,
          kind: map.get(NODE_KEY.kind),
          title: map.get(NODE_KEY.title),
          parent: map.get(NODE_KEY.parent),
          order: map.get(NODE_KEY.order),
          createdAt: map.get(NODE_KEY.createdAt),
          trashedAt: map.get(NODE_KEY.trashedAt),
          deletedAt: map.get(NODE_KEY.deletedAt),
        });
      }
    }
    return stored;
  }

  private currentView(): IndexView {
    if (this.view === null) {
      const stored = this.storedNodes();
      const tree = repairTree(stored);
      const nodesById = new Map<NodeId, TreeNode>();
      const trashedIds = new Set<NodeId>();
      const pages: IndexNode[] = [];
      walkDepthFirst(tree.roots, (node) => {
        nodesById.set(node.id, node);
        if (node.kind === 'page') {
          pages.push(node);
        }
      });
      walkDepthFirst(tree.trash, (node) => {
        nodesById.set(node.id, node);
        trashedIds.add(node.id);
      });
      const deletedPageIds = stored
        .filter(isStoredNode)
        .filter((node) => node.kind === 'page' && isTombstone(node))
        .map((node) => asPageId(node.id));
      this.view = { tree, nodesById, trashedIds, pages, deletedPageIds };
    }
    return this.view;
  }

  /** The stored map of a node that is neither unknown nor deleted for good. */
  private visibleNodeMap(id: NodeId): Y.Map<unknown> | undefined {
    if (!this.currentView().nodesById.has(id)) {
      return undefined;
    }
    const map = this.nodes.get(id);
    return map instanceof Y.Map ? (map as Y.Map<unknown>) : undefined;
  }

  /**
   * Turns a placement into what is stored — the parent — and where among that parent's children
   * the node goes. `movingId` is the node being moved, which does not count among its own new
   * siblings; `isCurrentPlace` says it is already exactly there.
   *
   * @throws RangeError if the parent is not a section of this notebook, both anchors are given,
   * or an anchor is the node itself.
   */
  private resolvePlacement(
    placement: NodePlacement,
    movingId: NodeId | null,
  ): { parent: string; siblingOrders: string[]; index: number; isCurrentPlace: boolean } {
    const { tree, nodesById } = this.currentView();
    const { parentId, before, after } = placement;
    let siblings: readonly TreeNode[] = tree.roots;
    if (parentId !== null) {
      const parent = nodesById.get(parentId);
      if (parent === undefined || parent.kind !== 'section') {
        throw new RangeError('The parent must be a section of this notebook');
      }
      siblings = parent.children;
    }
    if (before !== undefined && after !== undefined) {
      throw new RangeError('Give at most one of before and after');
    }
    const anchor = before ?? after;
    if (anchor !== undefined && anchor === movingId) {
      throw new RangeError('A node cannot be placed relative to itself');
    }
    const others = siblings.filter((sibling) => sibling.id !== movingId);
    const anchorIndex = others.findIndex((sibling) => sibling.id === anchor);
    // An anchor that is not among the children (it may just have been moved away by another
    // replica) leaves the request as "somewhere under this parent": append.
    const index =
      anchorIndex < 0 ? others.length : before !== undefined ? anchorIndex : anchorIndex + 1;
    return {
      parent: parentId ?? ROOT_PARENT,
      siblingOrders: others.map((sibling) => sibling.order),
      index,
      isCurrentPlace: movingId !== null && siblings[index]?.id === movingId,
    };
  }

  private createNode<Id extends NodeId>(
    id: Id,
    kind: NodeKind,
    title: string,
    placement: NodePlacement = { parentId: null },
  ): Id {
    assertString('title', title);
    const { parent, siblingOrders, index } = this.resolvePlacement(placement, null);
    const order = orderForInsertion(siblingOrders, index);
    const createdAt = this.now().toISOString();
    this.mutate(() => {
      this.nodes.set(
        id,
        new Y.Map<unknown>([
          [NODE_KEY.kind, kind],
          [NODE_KEY.title, title],
          [NODE_KEY.parent, parent],
          [NODE_KEY.order, order],
          [NODE_KEY.createdAt, createdAt],
        ]),
      );
    });
    return id;
  }

  private mutate(change: () => void): void {
    if (this.isDestroyed) {
      // An edit made now would reach neither the log nor any listener: it would be lost silently.
      throw new TypeError('The notebook index has been destroyed');
    }
    this.document.transact(change, LOCAL_ORIGIN);
  }

  private readonly finishTransaction = (transaction: Y.Transaction): void => {
    if (!this.hasUnreportedChange) {
      return;
    }
    this.hasUnreportedChange = false;
    notifyListeners(this.changeListeners, { origin: changeOriginOf(transaction) });
  };
}

/**
 * Creates an empty notebook index. Load it by passing the index's update batches to
 * `applyUpdateBatches`; persist it by appending what `onLocalUpdate` delivers.
 *
 * An index with no updates is a valid, empty notebook with default settings.
 */
export function createNotebookIndex(options: NotebookIndexOptions = {}): NotebookIndex {
  return new YjsNotebookIndex(options);
}
