import type { NodeId, PageId } from '../ids';
import type { MathSyntax, PaperStyle } from '../page/page-document';
import type {
  ChangeOrigin,
  ReplicatedDocument,
  Unsubscribe,
} from '../replication/replicated-document';

export type NodeKind = 'section' | 'page';

export interface NotebookSettings {
  readonly name: string;
  /** Paper style given to new pages. */
  readonly defaultPaper: PaperStyle;
  /** Math syntax stamped on new text blocks. */
  readonly defaultMathSyntax: MathSyntax;
  /** KaTeX macro definitions available to every LaTeX formula in the notebook, as TeX source. */
  readonly latexMacros: string;
  /** Typst source prepended to every Typst fragment in the notebook (`#let`, `#import`, `#set`). */
  readonly typstPreamble: string;
}

export const DEFAULT_NOTEBOOK_SETTINGS: NotebookSettings = {
  name: 'Notebook',
  defaultPaper: 'blank',
  defaultMathSyntax: 'latex',
  latexMacros: '',
  typstPreamble: '',
};

/** A section or page as stored. Tombstoned nodes are never returned. */
export interface IndexNode {
  readonly id: NodeId;
  readonly kind: NodeKind;
  readonly title: string;
  /** `null` for a top-level node. */
  readonly parentId: NodeId | null;
  /** Fractional-index key among siblings. */
  readonly order: string;
  /** ISO 8601. */
  readonly createdAt: string;
  /** ISO 8601 while the node is in the trash, otherwise `null`. */
  readonly trashedAt: string | null;
}

/** A node placed in the repaired tree. Pages never have children. */
export interface TreeNode extends IndexNode {
  readonly children: readonly TreeNode[];
}

/**
 * The notebook's structure as a tree, already repaired: cycles broken, orphans attached to the
 * root, siblings sorted by `(order, id)`. Deterministic for a given document state.
 */
export interface NotebookTree {
  /** Top-level nodes that are not in the trash, with their non-trashed descendants. */
  readonly roots: readonly TreeNode[];
  /** Trashed nodes, newest first. A trashed section carries its subtree with it. */
  readonly trash: readonly TreeNode[];
}

/** Where to put a node among its new siblings. Omit both anchors to append at the end. */
export interface NodePlacement {
  readonly parentId: NodeId | null;
  /** Place immediately before this sibling. */
  readonly before?: NodeId;
  /** Place immediately after this sibling. */
  readonly after?: NodeId;
}

export interface IndexChange {
  readonly origin: ChangeOrigin;
}

/**
 * The notebook index: section tree, page titles, ordering, trash and notebook settings, backed by
 * a CRDT. Page contents live in separate page documents keyed by `PageId`.
 */
export interface NotebookIndex extends ReplicatedDocument {
  // ── Reading ────────────────────────────────────────────────────────────────────────────────
  getSettings(): NotebookSettings;
  getNode(id: NodeId): IndexNode | undefined;
  /** The repaired tree. The same object is returned until the index next changes. */
  getTree(): NotebookTree;
  /** Every non-trashed page in tree order (depth first). Stable until the next change. */
  listPages(): readonly IndexNode[];
  /** True for any id that has, or ever had, a node — including tombstoned ones. */
  isKnownNode(id: NodeId): boolean;
  /**
   * Pages deleted for good. Their directories may be removed by any store and are never synced
   * (format specification §4.2).
   */
  listDeletedPageIds(): readonly PageId[];

  // ── Writing ────────────────────────────────────────────────────────────────────────────────
  updateSettings(settings: Partial<NotebookSettings>): void;
  createSection(title: string, placement?: NodePlacement): NodeId;
  createPage(title: string, placement?: NodePlacement): PageId;
  renameNode(id: NodeId, title: string): void;
  /**
   * Moves a node.
   * @throws RangeError if the move would put a section inside its own descendant, or the new
   * parent is a page.
   */
  moveNode(id: NodeId, placement: NodePlacement): void;
  trashNode(id: NodeId): void;
  restoreNode(id: NodeId): void;
  /**
   * Deletes a trashed node and its whole subtree for good by tombstoning them.
   * @throws RangeError if the node is not in the trash.
   */
  deleteNodePermanently(id: NodeId): void;

  // ── Observing ──────────────────────────────────────────────────────────────────────────────
  onChange(listener: (change: IndexChange) => void): Unsubscribe;
}
