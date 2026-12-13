import type { NodeId } from '../ids';
import { isIdString } from '../ids';
import type { NodeKind, NotebookTree, TreeNode } from './notebook-index';

/**
 * Turning the stored nodes of a notebook index into a tree (format specification §4.2).
 *
 * Concurrent edits can leave the stored parent links in states no single replica would write:
 * cycles, parents that are gone, equal order keys. The repair is a pure function of the stored
 * state, so every replica derives the same tree, and it is never written back.
 */

/** A node as stored: every field is whatever some replica wrote, or `undefined` if absent. */
export interface StoredIndexNode {
  readonly id: string;
  readonly kind: unknown;
  readonly title: unknown;
  /** A node id, or `''` for the root. */
  readonly parent: unknown;
  readonly order: unknown;
  readonly createdAt: unknown;
  readonly trashedAt: unknown;
  readonly deletedAt: unknown;
}

/** Order key assumed for a node that has none. */
export const DEFAULT_NODE_ORDER = 'a0';
/** Creation time reported for a node that has none: a valid date, obviously not a real one. */
export const UNKNOWN_CREATED_AT = '1970-01-01T00:00:00.000Z';

const NODE_KINDS: readonly NodeKind[] = ['section', 'page'];

type Mutable<Value> = { -readonly [Key in keyof Value]: Value[Key] };
interface WorkingNode extends Mutable<Omit<TreeNode, 'children'>> {
  readonly children: WorkingNode[];
}

function isNodeKind(value: unknown): value is NodeKind {
  return typeof value === 'string' && (NODE_KINDS as readonly string[]).includes(value);
}

/** True for a well-formed section or page node, whether or not it has been deleted for good. */
export function isStoredNode(
  node: StoredIndexNode,
): node is StoredIndexNode & { id: NodeId; kind: NodeKind } {
  return isIdString(node.id) && isNodeKind(node.kind);
}

/** True for a node deleted for good: it stays stored forever, but is never shown again. */
export function isTombstone(node: StoredIndexNode): boolean {
  return typeof node.deletedAt === 'string';
}

function compareSiblings(first: WorkingNode, second: WorkingNode): number {
  if (first.order !== second.order) {
    return first.order < second.order ? -1 : 1;
  }
  return first.id < second.id ? -1 : first.id > second.id ? 1 : 0;
}

function compareTrashed(first: WorkingNode, second: WorkingNode): number {
  const firstTrashedAt = first.trashedAt ?? '';
  const secondTrashedAt = second.trashedAt ?? '';
  if (firstTrashedAt !== secondTrashedAt) {
    // Newest first. ISO 8601 timestamps in UTC sort as text.
    return firstTrashedAt > secondTrashedAt ? -1 : 1;
  }
  return first.id < second.id ? -1 : first.id > second.id ? 1 : 0;
}

/** Steps 1 and 2: the visible nodes, each with a parent that exists and can have children. */
function readVisibleNodes(nodes: Iterable<StoredIndexNode>): Map<string, WorkingNode> {
  const visible = new Map<string, WorkingNode>();
  const storedParents = new Map<string, unknown>();
  for (const node of nodes) {
    if (!isStoredNode(node) || isTombstone(node)) {
      continue;
    }
    storedParents.set(node.id, node.parent);
    visible.set(node.id, {
      id: node.id,
      kind: node.kind,
      title: typeof node.title === 'string' ? node.title : '',
      parentId: null,
      order: typeof node.order === 'string' ? node.order : DEFAULT_NODE_ORDER,
      createdAt: typeof node.createdAt === 'string' ? node.createdAt : UNKNOWN_CREATED_AT,
      trashedAt: typeof node.trashedAt === 'string' ? node.trashedAt : null,
      children: [],
    });
  }
  for (const node of visible.values()) {
    const storedParent = storedParents.get(node.id);
    const parent = typeof storedParent === 'string' ? visible.get(storedParent) : undefined;
    // Absent, missing, tombstoned (so not visible) or a page: all attach to the root.
    node.parentId = parent !== undefined && parent.kind === 'section' ? parent.id : null;
  }
  return visible;
}

/**
 * Step 3. Every node has at most one parent, so each cycle is a simple loop; it is opened by
 * attaching its member with the smallest id to the root, which every replica picks alike.
 */
function breakCycles(visible: Map<string, WorkingNode>): void {
  const settled = new Set<WorkingNode>();
  for (const start of visible.values()) {
    const path: WorkingNode[] = [];
    const onPath = new Set<WorkingNode>();
    let current: WorkingNode | undefined = start;
    while (current !== undefined && !settled.has(current) && !onPath.has(current)) {
      path.push(current);
      onPath.add(current);
      current = current.parentId === null ? undefined : visible.get(current.parentId);
    }
    if (current !== undefined && onPath.has(current)) {
      const cycle = path.slice(path.indexOf(current));
      const smallest = cycle.reduce((least, member) => (member.id < least.id ? member : least));
      smallest.parentId = null;
    }
    for (const node of path) {
      settled.add(node);
    }
  }
}

/** Step 5, first half: a node is in the trash if it or any ancestor is trashed. */
function findTrashed(visible: Map<string, WorkingNode>): Set<WorkingNode> {
  const isInTrash = new Map<WorkingNode, boolean>();
  for (const start of visible.values()) {
    const path: WorkingNode[] = [];
    let current: WorkingNode | undefined = start;
    let inherited = false;
    while (current !== undefined) {
      const known = isInTrash.get(current);
      if (known !== undefined) {
        inherited = known;
        break;
      }
      path.push(current);
      current = current.parentId === null ? undefined : visible.get(current.parentId);
    }
    // Walk back down from the highest unknown ancestor, so each node sees its parent's answer.
    for (let index = path.length - 1; index >= 0; index -= 1) {
      const node = path[index];
      if (node !== undefined) {
        inherited = inherited || node.trashedAt !== null;
        isInTrash.set(node, inherited);
      }
    }
  }
  return new Set([...isInTrash].filter(([, trashed]) => trashed).map(([node]) => node));
}

/**
 * Builds the notebook tree from stored nodes. Pure and total: any input yields a tree, the same
 * one on every replica.
 *
 * 1. Nodes with a malformed id or an unknown `kind` are dropped; tombstoned nodes are hidden. A
 *    missing `title` reads as `''`, a missing `order` as `'a0'`.
 * 2. A node whose parent is absent, missing, tombstoned or a page is attached to the root.
 * 3. A cycle is broken by attaching its member with the smallest id to the root.
 * 4. Siblings are sorted by `(order, id)`.
 * 5. A node is in the trash if it or any ancestor has `trashedAt`. `roots` is the forest of nodes
 *    that are not; `trash` lists the topmost node of each trashed subtree, newest first, with
 *    its whole subtree.
 */
export function repairTree(nodes: Iterable<StoredIndexNode>): NotebookTree {
  const visible = readVisibleNodes(nodes);
  breakCycles(visible);
  const trashed = findTrashed(visible);

  const roots: WorkingNode[] = [];
  const trash: WorkingNode[] = [];
  // Visiting nodes in sibling order fills every `children` list already sorted.
  for (const node of [...visible.values()].sort(compareSiblings)) {
    const parent = node.parentId === null ? undefined : visible.get(node.parentId);
    if (trashed.has(node) && (parent === undefined || !trashed.has(parent))) {
      trash.push(node);
    } else if (parent === undefined) {
      roots.push(node);
    } else {
      parent.children.push(node);
    }
  }
  trash.sort(compareTrashed);
  return { roots, trash };
}
