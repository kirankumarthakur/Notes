import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import type { NodeId } from '../ids';
import { createNodeId, isIdString } from '../ids';
import { createSeededRandom } from '../testing/seeded-random';
import type { IndexChange, NotebookIndex, TreeNode } from './notebook-index';
import { DEFAULT_NOTEBOOK_SETTINGS } from './notebook-index';
import { createNotebookIndex } from './yjs-notebook-index';

type Outline = [string, Outline[]];

function outline(nodes: readonly TreeNode[]): Outline[] {
  return nodes.map((node) => [node.title, outline(node.children)]);
}

function titles(nodes: readonly { title: string }[]): string[] {
  return nodes.map((node) => node.title);
}

/** An index whose clock advances one minute per reading, so timestamps are distinct and known. */
function createClockedIndex(): NotebookIndex {
  let minute = 0;
  return createNotebookIndex({
    now: () => new Date(Date.UTC(2026, 11, 13, 10, minute++)),
  });
}

function probe(index: NotebookIndex): { changes: IndexChange[]; updates: Uint8Array[] } {
  const changes: IndexChange[] = [];
  const updates: Uint8Array[] = [];
  index.onChange((change) => changes.push(change));
  index.onLocalUpdate((update) => updates.push(update));
  return { changes, updates };
}

/** Stands in for another program writing to the index document. */
function foreignUpdate(
  index: NotebookIndex,
  write: (nodes: Y.Map<unknown>, document: Y.Doc) => void,
): Uint8Array {
  const document = new Y.Doc();
  Y.applyUpdateV2(document, index.encodeState());
  const before = Y.encodeStateVector(document);
  document.transact(() => write(document.getMap('nodes'), document));
  return Y.encodeStateAsUpdateV2(document, before);
}

function storedNodes(index: NotebookIndex): Record<string, Record<string, unknown>> {
  const document = new Y.Doc();
  Y.applyUpdateV2(document, index.encodeState());
  return document.getMap('nodes').toJSON() as Record<string, Record<string, unknown>>;
}

function sync(first: NotebookIndex, second: NotebookIndex): void {
  const firstState = first.encodeState();
  first.applyUpdateBatches([[second.encodeState()]]);
  second.applyUpdateBatches([[firstState]]);
}

describe('createNotebookIndex', () => {
  it('starts as an empty notebook with default settings', () => {
    const index = createNotebookIndex();
    expect(index.getSettings()).toEqual(DEFAULT_NOTEBOOK_SETTINGS);
    expect(index.getTree()).toEqual({ roots: [], trash: [] });
    expect(index.listPages()).toEqual([]);
    expect(index.listDeletedPageIds()).toEqual([]);
    expect(index.hasPendingUpdates).toBe(false);
  });
});

describe('settings', () => {
  it('updates the settings given and keeps the others', () => {
    const index = createNotebookIndex();
    const events = probe(index);
    index.updateSettings({ name: 'Physics', defaultMathSyntax: 'typst' });
    expect(index.getSettings()).toEqual({
      ...DEFAULT_NOTEBOOK_SETTINGS,
      name: 'Physics',
      defaultMathSyntax: 'typst',
    });
    index.updateSettings({
      defaultPaper: 'grid',
      latexMacros: '\\R: \\mathbb{R}',
      typstPreamble: '#let x = 1',
    });
    expect(index.getSettings()).toEqual({
      name: 'Physics',
      defaultPaper: 'grid',
      defaultMathSyntax: 'typst',
      latexMacros: '\\R: \\mathbb{R}',
      typstPreamble: '#let x = 1',
    });
    expect(events.changes).toEqual([{ origin: 'local' }, { origin: 'local' }]);
    expect(events.updates).toHaveLength(2);
  });

  it('writes nothing when nothing changes, and returns a stable object', () => {
    const index = createNotebookIndex();
    index.updateSettings({ name: 'Physics' });
    const events = probe(index);
    const settings = index.getSettings();
    index.updateSettings({ name: 'Physics' });
    index.updateSettings({});
    expect(events.updates).toEqual([]);
    expect(index.getSettings()).toBe(settings);
  });

  it('rejects invalid settings', () => {
    const index = createNotebookIndex();
    expect(() => index.updateSettings({ defaultPaper: 'lined' as 'ruled' })).toThrow(RangeError);
    expect(() => index.updateSettings({ defaultMathSyntax: 'mathml' as 'latex' })).toThrow(
      RangeError,
    );
    expect(() => index.updateSettings({ name: 5 as unknown as string })).toThrow(TypeError);
    expect(index.getSettings()).toEqual(DEFAULT_NOTEBOOK_SETTINGS);
  });

  it('falls back to defaults for stored values it cannot use', () => {
    const index = createNotebookIndex();
    index.applyUpdateBatches([
      [
        foreignUpdate(index, (_nodes, document) => {
          const meta = document.getMap('meta');
          meta.set('name', 42);
          meta.set('defaultPaper', 'hexagons');
          meta.set('defaultMathSyntax', null);
          meta.set('latexMacros', '\\x');
        }),
      ],
    ]);
    expect(index.getSettings()).toEqual({ ...DEFAULT_NOTEBOOK_SETTINGS, latexMacros: '\\x' });
  });
});

describe('creating nodes', () => {
  it('creates sections and pages, appending by default', () => {
    const index = createClockedIndex();
    const events = probe(index);
    const section = index.createSection('Lectures');
    const first = index.createPage('Week 1', { parentId: section });
    index.createPage('Week 2', { parentId: section });
    const loose = index.createPage('Scratch');

    expect(isIdString(section) && isIdString(first)).toBe(true);
    expect(outline(index.getTree().roots)).toEqual([
      [
        'Lectures',
        [
          ['Week 1', []],
          ['Week 2', []],
        ],
      ],
      ['Scratch', []],
    ]);
    expect(index.getNode(first)).toMatchObject({
      id: first,
      kind: 'page',
      title: 'Week 1',
      parentId: section,
      createdAt: '2026-12-13T10:01:00.000Z',
      trashedAt: null,
    });
    expect(index.getNode(section)).toMatchObject({ kind: 'section', parentId: null });
    expect(titles(index.listPages())).toEqual(['Week 1', 'Week 2', 'Scratch']);
    expect(index.isKnownNode(loose)).toBe(true);
    expect(index.isKnownNode(createNodeId())).toBe(false);
    expect(events.changes).toHaveLength(4);
    expect(events.updates).toHaveLength(4);
  });

  it('stores nodes as format §4.2 describes', () => {
    const index = createClockedIndex();
    const section = index.createSection('S');
    const page = index.createPage('P', { parentId: section });
    const stored = storedNodes(index);
    expect(stored[section]).toEqual({
      kind: 'section',
      title: 'S',
      parent: '',
      order: stored[section]?.['order'],
      createdAt: '2026-12-13T10:00:00.000Z',
    });
    expect(stored[page]).toMatchObject({ kind: 'page', title: 'P', parent: section });
  });

  it('places a node before or after a sibling', () => {
    const index = createNotebookIndex();
    const a = index.createPage('A');
    const c = index.createPage('C');
    index.createPage('B', { parentId: null, before: c });
    index.createPage('A2', { parentId: null, after: a });
    index.createPage('First', { parentId: null, before: a });
    index.createPage('Last', { parentId: null, after: c });
    index.createPage('Appended', { parentId: null, after: createNodeId() });
    expect(titles(index.getTree().roots)).toEqual([
      'First',
      'A',
      'A2',
      'B',
      'C',
      'Last',
      'Appended',
    ]);
  });

  it('rejects a parent that is not a section, and ambiguous anchors', () => {
    const index = createNotebookIndex();
    const page = index.createPage('P');
    const events = probe(index);
    expect(() => index.createPage('X', { parentId: page })).toThrow(RangeError);
    expect(() => index.createSection('X', { parentId: createNodeId() })).toThrow(RangeError);
    expect(() => index.createPage('X', { parentId: null, before: page, after: page })).toThrow(
      RangeError,
    );
    expect(() => index.createPage(7 as unknown as string)).toThrow(TypeError);
    expect(events.updates).toEqual([]);
  });

  it('returns the same tree and page list until the index changes', () => {
    const index = createNotebookIndex();
    const page = index.createPage('P');
    const tree = index.getTree();
    const pages = index.listPages();
    const node = index.getNode(page);
    expect(index.getTree()).toBe(tree);
    expect(index.listPages()).toBe(pages);
    expect(index.getNode(page)).toBe(node);
    index.updateSettings({ name: 'Other' });
    expect(index.getTree()).toBe(tree);
    index.renameNode(page, 'Renamed');
    expect(index.getTree()).not.toBe(tree);
    expect(titles(tree.roots)).toEqual(['P']);
  });
});

describe('renaming and moving', () => {
  it('renames a node and ignores unknown ids', () => {
    const index = createNotebookIndex();
    const page = index.createPage('Old');
    const events = probe(index);
    index.renameNode(page, 'New');
    index.renameNode(page, 'New');
    index.renameNode(createNodeId(), 'Nobody');
    expect(index.getNode(page)?.title).toBe('New');
    expect(events.updates).toHaveLength(1);
  });

  it('moves a node to another parent and among its siblings', () => {
    const index = createNotebookIndex();
    const first = index.createSection('First');
    const second = index.createSection('Second');
    const a = index.createPage('A', { parentId: first });
    const b = index.createPage('B', { parentId: first });
    const c = index.createPage('C', { parentId: first });

    index.moveNode(c, { parentId: first, before: a });
    expect(outline(index.getTree().roots)).toEqual([
      [
        'First',
        [
          ['C', []],
          ['A', []],
          ['B', []],
        ],
      ],
      ['Second', []],
    ]);
    index.moveNode(a, { parentId: second });
    index.moveNode(b, { parentId: second, before: a });
    index.moveNode(second, { parentId: first, after: c });
    expect(outline(index.getTree().roots)).toEqual([
      [
        'First',
        [
          ['C', []],
          [
            'Second',
            [
              ['B', []],
              ['A', []],
            ],
          ],
        ],
      ],
    ]);
    index.moveNode(second, { parentId: null, before: first });
    expect(titles(index.getTree().roots)).toEqual(['Second', 'First']);
    expect(index.getNode(second)?.parentId).toBeNull();
  });

  it('writes nothing when the node is already where it is asked to go', () => {
    const index = createNotebookIndex();
    const a = index.createPage('A');
    const b = index.createPage('B');
    const c = index.createPage('C');
    const events = probe(index);
    index.moveNode(c, { parentId: null });
    index.moveNode(b, { parentId: null, after: a });
    index.moveNode(b, { parentId: null, before: c });
    index.moveNode(a, { parentId: null, before: b });
    index.moveNode(createNodeId(), { parentId: null });
    expect(events.updates).toEqual([]);
    index.moveNode(a, { parentId: null });
    expect(titles(index.getTree().roots)).toEqual(['B', 'C', 'A']);
    expect(events.updates).toHaveLength(1);
  });

  it('refuses to move a section into itself or a descendant, or anything into a page', () => {
    const index = createNotebookIndex();
    const outer = index.createSection('Outer');
    const inner = index.createSection('Inner', { parentId: outer });
    const innermost = index.createSection('Innermost', { parentId: inner });
    const page = index.createPage('Page');
    const events = probe(index);
    expect(() => index.moveNode(outer, { parentId: outer })).toThrow(RangeError);
    expect(() => index.moveNode(outer, { parentId: innermost })).toThrow(RangeError);
    expect(() => index.moveNode(inner, { parentId: page })).toThrow(RangeError);
    expect(() => index.moveNode(inner, { parentId: createNodeId() })).toThrow(RangeError);
    expect(() => index.moveNode(inner, { parentId: null, before: inner })).toThrow(RangeError);
    expect(events.updates).toEqual([]);
  });

  it('lands after the tied run when siblings share an order key', () => {
    const index = createNotebookIndex();
    const ids = ['0000000000000001', '0000000000000002', '0000000000000003'] as NodeId[];
    index.applyUpdateBatches([
      [
        foreignUpdate(index, (nodes) => {
          ids.forEach((id, position) => {
            nodes.set(
              id,
              new Y.Map(
                Object.entries({
                  kind: 'page',
                  title: `T${position + 1}`,
                  parent: '',
                  order: 'a1',
                }),
              ),
            );
          });
          nodes.set(
            '0000000000000009',
            new Y.Map(Object.entries({ kind: 'page', title: 'Next', parent: '', order: 'a2' })),
          );
        }),
      ],
    ]);
    expect(titles(index.getTree().roots)).toEqual(['T1', 'T2', 'T3', 'Next']);
    index.createPage('New', { parentId: null, after: ids[0] as NodeId });
    expect(titles(index.getTree().roots)).toEqual(['T1', 'T2', 'T3', 'New', 'Next']);
  });
});

describe('trash and permanent deletion', () => {
  it('trashes and restores a node with its subtree', () => {
    const index = createClockedIndex();
    const section = index.createSection('Section');
    const page = index.createPage('Page', { parentId: section });
    const other = index.createPage('Other');

    index.trashNode(section);
    expect(titles(index.getTree().roots)).toEqual(['Other']);
    expect(outline(index.getTree().trash)).toEqual([['Section', [['Page', []]]]]);
    expect(index.getNode(section)?.trashedAt).toBe('2026-12-13T10:03:00.000Z');
    expect(index.getNode(page)).toMatchObject({ trashedAt: null, parentId: section });
    expect(titles(index.listPages())).toEqual(['Other']);
    expect(index.isKnownNode(page)).toBe(true);

    const events = probe(index);
    index.trashNode(section);
    expect(events.updates).toEqual([]);

    index.restoreNode(section);
    index.restoreNode(other);
    expect(outline(index.getTree().roots)).toEqual([
      ['Section', [['Page', []]]],
      ['Other', []],
    ]);
    expect(index.getTree().trash).toEqual([]);
    expect(events.updates).toHaveLength(1);
  });

  it('lists trashed nodes newest first', () => {
    const index = createClockedIndex();
    const a = index.createPage('A');
    const b = index.createPage('B');
    const c = index.createPage('C');
    index.trashNode(b);
    index.trashNode(c);
    index.trashNode(a);
    expect(titles(index.getTree().trash)).toEqual(['A', 'C', 'B']);
  });

  it('deletes a trashed subtree for good, leaving tombstones', () => {
    const index = createClockedIndex();
    const section = index.createSection('Section');
    const inner = index.createSection('Inner', { parentId: section });
    const pageOne = index.createPage('One', { parentId: section });
    const pageTwo = index.createPage('Two', { parentId: inner });
    const survivor = index.createPage('Survivor');
    index.trashNode(section);
    const events = probe(index);

    index.deleteNodePermanently(section);

    expect(events.updates).toHaveLength(1);
    expect(index.getTree()).toMatchObject({ trash: [] });
    expect(titles(index.getTree().roots)).toEqual(['Survivor']);
    expect(index.getNode(section)).toBeUndefined();
    expect(index.getNode(pageOne)).toBeUndefined();
    expect(new Set(index.listDeletedPageIds())).toEqual(new Set([pageOne, pageTwo]));
    for (const id of [section, inner, pageOne, pageTwo]) {
      expect(index.isKnownNode(id)).toBe(true);
    }
    expect(index.isKnownNode(survivor)).toBe(true);

    // The tombstone stays in the document, with its title blanked.
    expect(storedNodes(index)[pageTwo]).toMatchObject({
      kind: 'page',
      title: '',
      deletedAt: '2026-12-13T10:06:00.000Z',
    });

    // Nothing brings a tombstone back, and deleting twice is harmless.
    index.restoreNode(pageOne);
    index.renameNode(pageOne, 'Zombie');
    index.trashNode(pageOne);
    index.moveNode(pageOne, { parentId: null });
    index.deleteNodePermanently(section);
    expect(events.updates).toHaveLength(1);
    expect(storedNodes(index)[pageOne]).toMatchObject({ title: '' });
  });

  it('deletes a node that is in the trash through an ancestor', () => {
    const index = createNotebookIndex();
    const section = index.createSection('Section');
    const page = index.createPage('Page', { parentId: section });
    index.trashNode(section);
    index.deleteNodePermanently(page);
    expect(index.listDeletedPageIds()).toEqual([page]);
    expect(outline(index.getTree().trash)).toEqual([['Section', []]]);
  });

  it('refuses to delete for good a node that is not in the trash', () => {
    const index = createNotebookIndex();
    const page = index.createPage('Page');
    expect(() => index.deleteNodePermanently(page)).toThrow(RangeError);
    expect(index.getNode(page)).toBeDefined();
    expect(() => index.deleteNodePermanently(createNodeId())).not.toThrow();
    expect(index.listDeletedPageIds()).toEqual([]);
  });

  it('refuses to create or move anything under a tombstoned section', () => {
    const index = createNotebookIndex();
    const section = index.createSection('Section');
    const page = index.createPage('Page');
    index.trashNode(section);
    index.deleteNodePermanently(section);
    expect(() => index.createPage('X', { parentId: section })).toThrow(RangeError);
    expect(() => index.moveNode(page, { parentId: section })).toThrow(RangeError);
  });
});

describe('replication', () => {
  it('reports remote changes with their origin, and no local update', () => {
    const author = createNotebookIndex();
    author.createPage('Page');
    author.updateSettings({ name: 'Shared' });
    const reader = createNotebookIndex();
    const events = probe(reader);
    reader.applyUpdateBatches([[author.encodeState()]]);
    expect(events.changes).toEqual([{ origin: 'remote' }]);
    expect(events.updates).toEqual([]);
    expect(titles(reader.listPages())).toEqual(['Page']);
    expect(reader.getSettings().name).toBe('Shared');
    expect(reader.isEquivalentTo([author.encodeState()])).toBe(true);
  });

  it('repairs a cycle made by concurrent moves, identically on both replicas', () => {
    const first = createNotebookIndex();
    const a = first.createSection('A');
    const b = first.createSection('B');
    const second = createNotebookIndex();
    sync(first, second);

    first.moveNode(a, { parentId: b });
    second.moveNode(b, { parentId: a });
    sync(first, second);

    const smaller = a < b ? 'A' : 'B';
    const larger = a < b ? 'B' : 'A';
    for (const index of [first, second]) {
      expect(outline(index.getTree().roots)).toEqual([[smaller, [[larger, []]]]]);
    }
    // The repair is not written back: the stored parents still form the cycle.
    expect(storedNodes(first)[a]?.['parent']).toBe(b);
    expect(storedNodes(first)[b]?.['parent']).toBe(a);
    // Moving the node that was shown inside the other to the top level really stores that, and
    // the other node's stored parent — no longer part of a cycle — takes effect.
    first.moveNode(a < b ? b : a, { parentId: null });
    expect(outline(first.getTree().roots)).toEqual([[larger, [[smaller, []]]]]);
  });

  it('keeps a page that was moved into a section while that section was deleted for good', () => {
    const first = createNotebookIndex();
    const section = first.createSection('Section');
    const page = first.createPage('Page');
    const second = createNotebookIndex();
    sync(first, second);

    first.trashNode(section);
    first.deleteNodePermanently(section);
    second.moveNode(page, { parentId: section });
    sync(first, second);

    for (const index of [first, second]) {
      expect(outline(index.getTree().roots)).toEqual([['Page', []]]);
      expect(index.listDeletedPageIds()).toEqual([]);
      expect(index.getNode(page)?.parentId).toBeNull();
    }
  });

  it('skips nodes it cannot read and leaves them stored', () => {
    const index = createNotebookIndex();
    const good = index.createPage('Good');
    index.applyUpdateBatches([
      [
        foreignUpdate(index, (nodes) => {
          nodes.set('0000000000000001', 'a string');
          nodes.set(
            '0000000000000002',
            new Y.Map(Object.entries({ kind: 'notebook', title: 'X' })),
          );
          nodes.set('not an id', new Y.Map(Object.entries({ kind: 'page', title: 'Y' })));
          nodes.set('0000000000000003', new Y.Map(Object.entries({ kind: 'page' })));
        }),
      ],
    ]);
    expect(titles(index.getTree().roots).sort()).toEqual(['', 'Good']);
    expect(index.getNode('0000000000000003' as NodeId)).toMatchObject({ title: '', order: 'a0' });
    expect(index.getNode('0000000000000002' as NodeId)).toBeUndefined();
    index.renameNode(good, 'Still good');
    expect(Object.keys(storedNodes(index))).toHaveLength(5);
  });

  it('converges on the same tree after random concurrent edits', () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const random = createSeededRandom(seed);
      const replicas = [createClockedIndex(), createClockedIndex(), createClockedIndex()];
      const everyNodeId = (index: NotebookIndex): NodeId[] => {
        const ids: NodeId[] = [];
        const visit = (nodes: readonly TreeNode[]): void => {
          for (const node of nodes) {
            ids.push(node.id);
            visit(node.children);
          }
        };
        visit(index.getTree().roots);
        visit(index.getTree().trash);
        return ids;
      };

      for (let step = 0; step < 120; step += 1) {
        const index = random.pick(replicas);
        const ids = everyNodeId(index);
        const id = ids.length > 0 ? random.pick(ids) : undefined;
        const sections = ids.filter((candidate) => index.getNode(candidate)?.kind === 'section');
        const parentId = sections.length > 0 && random.chance(0.6) ? random.pick(sections) : null;
        try {
          switch (random.integer(9)) {
            case 0:
              index.createSection(`S${step}`, { parentId });
              break;
            case 1:
            case 2:
              index.createPage(`P${step}`, { parentId });
              break;
            case 3:
              if (id !== undefined) {
                index.renameNode(id, `R${step}`);
              }
              break;
            case 4:
              if (id !== undefined) {
                const siblings = ids.filter((candidate) => candidate !== id);
                index.moveNode(
                  id,
                  siblings.length > 0 && random.chance(0.5)
                    ? { parentId, before: random.pick(siblings) }
                    : { parentId },
                );
              }
              break;
            case 5:
              if (id !== undefined) {
                index.trashNode(id);
              }
              break;
            case 6:
              if (id !== undefined) {
                index.restoreNode(id);
              }
              break;
            case 7:
              if (id !== undefined) {
                index.deleteNodePermanently(id);
              }
              break;
            default:
              sync(index, random.pick(replicas));
              break;
          }
        } catch (error) {
          // Random moves and deletions are often invalid; those must be refused, not half-applied.
          expect(error).toBeInstanceOf(RangeError);
        }
      }

      const [first, second, third] = replicas as [NotebookIndex, NotebookIndex, NotebookIndex];
      sync(first, second);
      sync(second, third);
      sync(first, third);
      sync(first, second);
      expect(second.getTree()).toEqual(first.getTree());
      expect(third.getTree()).toEqual(first.getTree());
      expect(third.listPages()).toEqual(first.listPages());
      expect([...third.listDeletedPageIds()].sort()).toEqual(
        [...first.listDeletedPageIds()].sort(),
      );
      // A deleted page is never also listed as a live one.
      const live = new Set(everyNodeId(first));
      expect(first.listDeletedPageIds().some((id) => live.has(id))).toBe(false);
    }
  });

  it('compacts like any replicated document', () => {
    const index = createNotebookIndex();
    const updates: Uint8Array[] = [];
    index.onLocalUpdate((update) => updates.push(update));
    const section = index.createSection('Section');
    const page = index.createPage('Page', { parentId: section });
    index.renameNode(page, 'Renamed many times');
    index.renameNode(page, 'Renamed');
    index.trashNode(section);
    index.deleteNodePermanently(section);
    index.createPage('Kept');

    const snapshot = index.encodeStateAuthoredIn(updates);
    expect(index.isEquivalentTo([snapshot])).toBe(true);
    const rebuilt = createNotebookIndex();
    rebuilt.applyUpdateBatches([[snapshot]]);
    expect(rebuilt.getTree()).toEqual(index.getTree());
    expect(rebuilt.listDeletedPageIds()).toEqual([page]);
    expect(rebuilt.isKnownNode(section)).toBe(true);
  });
});

describe('destroy', () => {
  it('releases listeners and refuses further edits', () => {
    const index = createNotebookIndex();
    const events = probe(index);
    index.destroy();
    index.destroy();
    expect(() => index.createPage('Late')).toThrow(TypeError);
    expect(() => index.updateSettings({ name: 'Late' })).toThrow(TypeError);
    expect(events.changes).toEqual([]);
    expect(events.updates).toEqual([]);
  });

  it('stops notifying a listener that unsubscribed', () => {
    const index = createNotebookIndex();
    let count = 0;
    const unsubscribe = index.onChange(() => (count += 1));
    index.createPage('One');
    unsubscribe();
    index.createPage('Two');
    expect(count).toBe(1);
  });
});
