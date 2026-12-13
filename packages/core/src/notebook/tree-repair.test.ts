import { describe, expect, it } from 'vitest';
import { createSeededRandom } from '../testing/seeded-random';
import type { TreeNode } from './notebook-index';
import type { StoredIndexNode } from './tree-repair';
import { repairTree } from './tree-repair';

/** Readable 16-character ids: `id('a')` is `aaaaaaaaaaaaaaaa`. */
function id(letter: string): string {
  return letter.repeat(16);
}

function node(letter: string, fields: Partial<Omit<StoredIndexNode, 'id'>> = {}): StoredIndexNode {
  return {
    id: id(letter),
    kind: 'section',
    title: letter.toUpperCase(),
    parent: '',
    order: 'a0',
    createdAt: '2026-12-13T10:00:00.000Z',
    trashedAt: undefined,
    deletedAt: undefined,
    ...fields,
  };
}

/** A tree as nested `[title, children]` pairs, which is all most assertions care about. */
type Outline = [string, Outline[]];

function outline(nodes: readonly TreeNode[]): Outline[] {
  return nodes.map((treeNode) => [treeNode.title, outline(treeNode.children)]);
}

function everyNode(nodes: readonly TreeNode[]): TreeNode[] {
  return nodes.flatMap((treeNode) => [treeNode, ...everyNode(treeNode.children)]);
}

describe('repairTree', () => {
  it('builds the tree, sorting siblings by order', () => {
    const tree = repairTree([
      node('c', { order: 'a2' }),
      node('a', { order: 'a1' }),
      node('p', { kind: 'page', parent: id('a'), order: 'a1' }),
      node('q', { kind: 'page', parent: id('a'), order: 'a0' }),
      node('b', { parent: id('a'), order: 'a2' }),
      node('r', { kind: 'page', parent: id('b') }),
    ]);
    expect(outline(tree.roots)).toEqual([
      [
        'A',
        [
          ['Q', []],
          ['P', []],
          ['B', [['R', []]]],
        ],
      ],
      ['C', []],
    ]);
    expect(tree.trash).toEqual([]);
    const [a] = tree.roots;
    expect(a?.parentId).toBeNull();
    expect(a?.children[2]?.parentId).toBe(id('a'));
  });

  it('yields an empty tree for no nodes', () => {
    expect(repairTree([])).toEqual({ roots: [], trash: [] });
  });

  it('breaks ties in order by id', () => {
    const tree = repairTree([node('z'), node('m'), node('b'), node('y')]);
    expect(outline(tree.roots).map(([title]) => title)).toEqual(['B', 'M', 'Y', 'Z']);
  });

  it('drops nodes of unknown kind or with a malformed id, and hides tombstones', () => {
    const tree = repairTree([
      node('a'),
      node('b', { kind: 'notebook' }),
      node('c', { kind: undefined }),
      { ...node('d'), id: 'short' },
      node('e', { deletedAt: '2026-12-13T11:00:00.000Z', title: '' }),
    ]);
    expect(outline(tree.roots)).toEqual([['A', []]]);
  });

  it('defaults a missing title, order and creation time', () => {
    const tree = repairTree([
      node('b', { title: undefined, order: undefined, createdAt: undefined }),
      node('a', { title: 42, order: 7, createdAt: null }),
      node('c', { order: 'a00' }),
    ]);
    expect(tree.roots.map((root) => [root.id, root.title, root.order])).toEqual([
      [id('a'), '', 'a0'],
      [id('b'), '', 'a0'],
      [id('c'), 'C', 'a00'],
    ]);
    expect(Number.isNaN(Date.parse(tree.roots[0]?.createdAt ?? ''))).toBe(false);
  });

  it('attaches orphans to the root', () => {
    const tree = repairTree([
      node('a', { parent: id('x') }),
      node('b', { parent: 17 }),
      node('c', { parent: undefined }),
      node('d', { deletedAt: '2026-12-13T11:00:00.000Z' }),
      node('e', { parent: id('d'), order: 'a1' }),
      node('p', { kind: 'page', order: 'a2' }),
      node('f', { parent: id('p'), order: 'a3' }),
      node('g', { parent: id('g'), order: 'a4' }),
    ]);
    expect(outline(tree.roots).map(([title]) => title)).toEqual([
      'A',
      'B',
      'C',
      'E',
      'P',
      'F',
      'G',
    ]);
    expect(everyNode(tree.roots).every((treeNode) => treeNode.parentId === null)).toBe(true);
  });

  it('breaks a cycle at its member with the smallest id', () => {
    const tree = repairTree([
      node('c', { parent: id('b') }),
      node('b', { parent: id('a') }),
      node('a', { parent: id('c') }),
      node('d', { parent: id('c') }),
    ]);
    // a ← b ← c ← a: `a` goes to the root and keeps the rest of the loop below it.
    expect(outline(tree.roots)).toEqual([['A', [['B', [['C', [['D', []]]]]]]]]);
  });

  it('breaks each of several cycles, and leaves chains that hang off them attached', () => {
    const tree = repairTree([
      node('m', { parent: id('n') }),
      node('n', { parent: id('m') }),
      node('x', { parent: id('y') }),
      node('y', { parent: id('z') }),
      node('z', { parent: id('x') }),
      node('t', { parent: id('z'), order: 'a5' }),
      node('w', { parent: id('t') }),
    ]);
    expect(outline(tree.roots)).toEqual([
      ['M', [['N', []]]],
      [
        'X',
        [
          [
            'Z',
            [
              ['Y', []],
              ['T', [['W', []]]],
            ],
          ],
        ],
      ],
    ]);
  });

  it('gives the same tree whatever order the nodes are read in', () => {
    const random = createSeededRandom(31);
    const letters = 'abcdefghjkmnpqrstvwxyz'.split('');
    for (let round = 0; round < 200; round += 1) {
      const nodes = letters.slice(0, 3 + random.integer(letters.length - 3)).map((letter) =>
        node(letter, {
          kind: random.chance(0.25) ? 'page' : 'section',
          parent: random.chance(0.2) ? '' : id(random.pick(letters)),
          order: random.chance(0.2) ? undefined : random.pick(['a0', 'a1', 'a1', 'a2']),
          trashedAt: random.chance(0.15)
            ? `2026-12-13T1${random.integer(10)}:00:00.000Z`
            : undefined,
          deletedAt: random.chance(0.1) ? '2026-12-14T00:00:00.000Z' : undefined,
        }),
      );
      const expected = repairTree(nodes);
      const reordered = [...nodes].sort(() => random.next() - 0.5);
      expect(repairTree(reordered)).toEqual(expected);

      // Every visible node appears exactly once, and the tree really is one.
      const placed = [...everyNode(expected.roots), ...everyNode(expected.trash)];
      const visibleIds = nodes
        .filter((stored) => stored.deletedAt === undefined)
        .map((stored) => stored.id);
      expect(placed.map((treeNode) => treeNode.id).sort()).toEqual(visibleIds.sort());
      for (const parent of placed) {
        expect(parent.kind === 'page' ? parent.children : []).toEqual([]);
        for (const child of parent.children) {
          expect(child.parentId).toBe(parent.id);
        }
      }
    }
  });

  it('moves a trashed node, with its subtree, to the trash', () => {
    const tree = repairTree([
      node('a'),
      node('b', { parent: id('a'), trashedAt: '2026-12-13T12:00:00.000Z' }),
      node('c', { parent: id('b') }),
      node('p', { kind: 'page', parent: id('c') }),
      node('d', { parent: id('a'), order: 'a1' }),
    ]);
    expect(outline(tree.roots)).toEqual([['A', [['D', []]]]]);
    expect(outline(tree.trash)).toEqual([['B', [['C', [['P', []]]]]]]);
    expect(tree.trash[0]?.parentId).toBe(id('a'));
    expect(tree.trash[0]?.trashedAt).toBe('2026-12-13T12:00:00.000Z');
    expect(tree.trash[0]?.children[0]?.trashedAt).toBeNull();
  });

  it('lists only the topmost node of a trashed subtree, newest first', () => {
    const tree = repairTree([
      node('a', { trashedAt: '2026-12-13T12:00:00.000Z' }),
      node('b', { parent: id('a'), trashedAt: '2026-12-13T09:00:00.000Z' }),
      node('c', { trashedAt: '2026-12-13T15:00:00.000Z' }),
      node('d', { trashedAt: '2026-12-13T12:00:00.000Z' }),
      node('e'),
    ]);
    expect(outline(tree.trash)).toEqual([
      ['C', []],
      ['A', [['B', []]]],
      ['D', []],
    ]);
    expect(outline(tree.roots)).toEqual([['E', []]]);
  });

  it('surfaces a node whose trashed parent was deleted for good', () => {
    const tree = repairTree([
      node('a', { trashedAt: '2026-12-13T12:00:00.000Z', deletedAt: '2026-12-13T13:00:00.000Z' }),
      node('p', { kind: 'page', parent: id('a') }),
    ]);
    // The page was moved in concurrently and missed the deletion: it must not vanish.
    expect(outline(tree.roots)).toEqual([['P', []]]);
    expect(tree.trash).toEqual([]);
  });

  it('copes with a very deep chain without overflowing the stack', () => {
    const letters = '0123456789abcdefghjkmnpqrstvwxyz';
    const idOf = (index: number): string => {
      let text = '';
      let rest = index;
      for (let digit = 0; digit < 16; digit += 1) {
        text = (letters[rest % 32] ?? '0') + text;
        rest = Math.floor(rest / 32);
      }
      return text;
    };
    const nodes: StoredIndexNode[] = [];
    for (let index = 0; index < 50_000; index += 1) {
      nodes.push({ ...node('a'), id: idOf(index), parent: index === 0 ? '' : idOf(index - 1) });
    }
    const tree = repairTree(nodes);
    let depth = 0;
    let current = tree.roots[0];
    while (current !== undefined) {
      depth += 1;
      current = current.children[0];
    }
    expect(depth).toBe(50_000);
  });
});
