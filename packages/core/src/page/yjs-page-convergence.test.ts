import { describe, expect, it } from 'vitest';
import { rotationAffine, scalingAffine, translationAffine } from '../geometry';
import type { ElementId } from '../ids';
import {
  HIGHLIGHTER_STYLE,
  PEN_STYLE,
  idsOf,
  image,
  penStroke,
  probe,
  strokeOf,
  textBlock,
} from '../testing/page-fixtures';
import { createSeededRandom } from '../testing/seeded-random';
import type { SeededRandom } from '../testing/seeded-random';
import type { PageDocument, PageElement } from './page-document';
import { PAPER_STYLES } from './page-document';
import { createPageDocument } from './yjs-page-document';

interface Replica {
  readonly page: PageDocument;
  /** Every update this replica produced, in order. */
  readonly produced: Uint8Array[];
}

function createReplica(): Replica {
  const page = createPageDocument();
  const produced: Uint8Array[] = [];
  page.onLocalUpdate((update) => produced.push(update));
  return { page, produced };
}

function shuffled<Value>(values: readonly Value[], random: SeededRandom): Value[] {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = random.integer(index + 1);
    [result[index], result[other]] = [result[other] as Value, result[index] as Value];
  }
  return result;
}

/** Everything observable about a page, as plain data that two replicas can be compared by. */
function describePage(page: PageDocument): unknown {
  return {
    paper: page.getPaper(),
    elements: page.listElements().map((element: PageElement) =>
      element.kind === 'stroke'
        ? {
            ...element,
            samples: Array.from(element.samples.positions),
          }
        : element.kind === 'text'
          ? { ...element, markdown: page.getTextBlockMarkdown(element.id) }
          : element,
    ),
  };
}

function randomEdit(page: PageDocument, random: SeededRandom): void {
  const elements = page.listElements();
  const any = elements.length > 0 ? random.pick(elements) : undefined;
  const strokes = elements.filter((element) => element.kind === 'stroke');
  const texts = elements.filter((element) => element.kind === 'text');
  const someIds = idsOf(elements.filter(() => random.chance(0.3)));
  const choice = random.integer(16);
  switch (choice) {
    case 0:
    case 1:
    case 2:
      page.addStroke(
        penStroke({
          x: random.integer(500),
          y: random.integer(500),
          sampleCount: 1 + random.integer(12),
          style: random.chance(0.3) ? HIGHLIGHTER_STYLE : PEN_STYLE,
        }),
      );
      break;
    case 3:
      page.addTextBlock(textBlock(random.pick(['', 'hello', '# Title\n\ntext'])));
      break;
    case 4:
      page.addImage(image({ x: random.integer(300), isLocked: random.chance(0.2) }));
      break;
    case 5:
      page.removeElements(someIds.slice(0, 2));
      break;
    case 6:
      page.transformElements(
        someIds,
        random.pick([
          translationAffine(random.integer(40) - 20, random.integer(40) - 20),
          scalingAffine(1.5, 1.5, { x: 100, y: 100 }),
          rotationAffine(Math.PI / 6, { x: 50, y: 50 }),
        ]),
      );
      break;
    case 7:
      page.setStrokeStyle(someIds, {
        color: random.pick(['#ff0000ff', '#00ff00ff', '#0000ffff']),
        width: 1 + random.integer(5),
      });
      break;
    case 8:
    case 9: {
      const stroke = strokes.length > 0 ? random.pick(strokes) : undefined;
      if (stroke?.kind === 'stroke') {
        const from = random.between(0, stroke.samples.count);
        page.eraseStrokeIntervals(stroke.id, [{ from, to: from + random.between(0.2, 4) }]);
      }
      break;
    }
    case 10:
    case 11: {
      const block = texts.length > 0 ? random.pick(texts) : undefined;
      if (block !== undefined) {
        const markdown = page.getTextBlockMarkdown(block.id) ?? '';
        const index = random.integer(markdown.length + 1);
        page.setTextBlockMarkdown(
          block.id,
          random.chance(0.7)
            ? markdown.slice(0, index) +
                random.pick(['x', ' and ', '$a^2$']) +
                markdown.slice(index)
            : markdown.slice(0, index) + markdown.slice(index + 2),
        );
      }
      break;
    }
    case 12:
      if (random.chance(0.5)) {
        page.bringToFront(someIds);
      } else {
        page.sendToBack(someIds);
      }
      break;
    case 13:
      page.setPaper(random.pick(PAPER_STYLES));
      break;
    case 14:
      if (random.chance(0.7)) {
        page.undo();
      } else {
        page.redo();
      }
      break;
    default:
      if (any?.kind === 'stroke') {
        page.replaceStrokes([any.id], [penStroke({ y: random.integer(500) })]);
      } else if (any?.kind === 'text') {
        page.setTextBlockFrame(any.id, {
          x: random.integer(300),
          width: 100 + random.integer(300),
        });
      } else if (any?.kind === 'image') {
        page.setImageFrame(any.id, { y: random.integer(300), height: 50 + random.integer(100) });
      }
      break;
  }
}

describe('convergence', () => {
  it('reaches the same page on every replica, whatever order updates arrive in', () => {
    for (let seed = 1; seed <= 25; seed += 1) {
      const random = createSeededRandom(seed);
      const replicas = [createReplica(), createReplica(), createReplica()];

      for (let step = 0; step < 150; step += 1) {
        const replica = random.pick(replicas);
        if (random.chance(0.8)) {
          randomEdit(replica.page, random);
        } else {
          // A partial, shuffled delivery: some updates arrive before what they depend on.
          const source = random.pick(replicas);
          const some = source.produced.filter(() => random.chance(0.6));
          replica.page.applyUpdateBatches([shuffled(some, random)]);
        }
      }

      const everything = replicas.flatMap((replica) => replica.produced);
      for (const replica of replicas) {
        const delivery = shuffled([...everything, ...everything.slice(0, 20)], random);
        const cut = random.integer(delivery.length);
        replica.page.applyUpdateBatches([delivery.slice(0, cut)]);
        replica.page.applyUpdateBatches([delivery.slice(cut)]);
        expect(replica.page.hasPendingUpdates).toBe(false);
      }

      const [first, second, third] = replicas as [Replica, Replica, Replica];
      const expected = describePage(first.page);
      expect(describePage(second.page)).toEqual(expected);
      expect(describePage(third.page)).toEqual(expected);

      // A replica that was never there loads the same page from the segments alone.
      const late = createPageDocument();
      late.applyUpdateBatches(
        shuffled(
          replicas.map((replica) => replica.produced),
          random,
        ),
      );
      expect(describePage(late)).toEqual(expected);
      expect(late.isEquivalentTo([first.page.encodeState()])).toBe(true);
    }
  });

  it('compacts a replica’s updates into a snapshot that rebuilds the same page', () => {
    for (let seed = 100; seed < 120; seed += 1) {
      const random = createSeededRandom(seed);
      const replicas = [createReplica(), createReplica(), createReplica()];
      for (let step = 0; step < 120; step += 1) {
        const replica = random.pick(replicas);
        if (random.chance(0.8)) {
          randomEdit(replica.page, random);
        } else {
          replica.page.applyUpdateBatches([random.pick(replicas).produced]);
        }
      }
      const [compacting, ...others] = replicas as [Replica, Replica, Replica];
      const foreign = others.flatMap((replica) => replica.produced);
      compacting.page.applyUpdateBatches(others.map((replica) => replica.produced));
      expect(compacting.page.hasPendingUpdates).toBe(false);

      // S: the closed part of this replica's log. What it wrote since stays as it is.
      const closedCount = random.integer(compacting.produced.length + 1);
      const superseded = compacting.produced.slice(0, closedCount);
      const active = compacting.produced.slice(closedCount);
      const snapshot = compacting.page.encodeStateAuthoredIn(superseded);

      expect(compacting.page.isEquivalentTo([snapshot, ...active, ...foreign])).toBe(true);
      const rebuilt = createPageDocument();
      rebuilt.applyUpdateBatches([shuffled([...foreign, snapshot, ...active], random)]);
      expect(rebuilt.hasPendingUpdates).toBe(false);
      expect(describePage(rebuilt)).toEqual(describePage(compacting.page));
    }
  });
});

describe('concurrent edits', () => {
  function pair(): [Replica, Replica] {
    return [createReplica(), createReplica()];
  }

  function exchange(first: Replica, second: Replica): void {
    first.page.applyUpdateBatches([second.produced]);
    second.page.applyUpdateBatches([first.produced]);
  }

  it('unites cuts made to different parts of the same stroke', () => {
    const [first, second] = pair();
    const id = first.page.addStroke(penStroke({ sampleCount: 21 }));
    exchange(first, second);

    first.page.eraseStrokeIntervals(id, [{ from: 2, to: 5 }]);
    second.page.eraseStrokeIntervals(id, [{ from: 12, to: 15 }]);
    second.page.transformElements([id], translationAffine(7, 0));
    exchange(first, second);

    for (const { page } of [first, second]) {
      expect(strokeOf(page, id).cuts).toEqual([
        { from: 2, to: 5 },
        { from: 12, to: 15 },
      ]);
      expect(strokeOf(page, id).transform).toEqual([1, 0, 0, 1, 7, 0]);
    }

    // Undoing an erase removes that replica's cut and nothing else.
    expect(first.page.undo()).toBe('applied');
    exchange(first, second);
    for (const { page } of [first, second]) {
      expect(strokeOf(page, id).cuts).toEqual([{ from: 12, to: 15 }]);
    }
  });

  it('keeps edits to different properties of one element', () => {
    const [first, second] = pair();
    const id = first.page.addStroke(penStroke());
    exchange(first, second);
    first.page.setStrokeStyle([id], { color: '#ff0000ff' });
    second.page.setStrokeStyle([id], { width: 9 });
    exchange(first, second);
    for (const { page } of [first, second]) {
      expect(strokeOf(page, id).style).toMatchObject({ color: '#ff0000ff', width: 9 });
    }
  });

  it('resolves a concurrent delete and edit to deleted', () => {
    const [first, second] = pair();
    const strokeId = first.page.addStroke(penStroke());
    const textId = first.page.addTextBlock(textBlock('text'));
    exchange(first, second);

    first.page.removeElements([strokeId, textId]);
    second.page.transformElements([strokeId], translationAffine(5, 5));
    second.page.eraseStrokeIntervals(strokeId, [{ from: 1, to: 2 }]);
    second.page.setTextBlockMarkdown(textId, 'text, edited');
    const events = probe(second.page);
    exchange(first, second);

    for (const { page } of [first, second]) {
      expect(page.elementCount).toBe(0);
    }
    expect(events.changes).toMatchObject([{ origin: 'remote', added: [], updated: [] }]);
    expect(new Set(events.changes[0]?.removed)).toEqual(new Set([strokeId, textId]));
  });

  it('merges text typed into the same block on two replicas', () => {
    const [first, second] = pair();
    const id = first.page.addTextBlock(textBlock('middle'));
    exchange(first, second);
    first.page.setTextBlockMarkdown(id, 'start middle');
    second.page.setTextBlockMarkdown(id, 'middle end');
    const events = probe(first.page);
    exchange(first, second);
    expect(first.page.getTextBlockMarkdown(id)).toBe('start middle end');
    expect(second.page.getTextBlockMarkdown(id)).toBe('start middle end');
    expect(events.changes).toMatchObject([{ origin: 'remote', textEdited: [id], updated: [] }]);
  });

  it('orders strokes appended offline the same way on both replicas', () => {
    const [first, second] = pair();
    const base = first.page.addStroke(penStroke());
    exchange(first, second);
    const fromFirst = first.page.addStrokes([penStroke({ y: 1 }), penStroke({ y: 2 })]);
    const fromSecond = second.page.addStrokes([penStroke({ y: 3 }), penStroke({ y: 4 })]);
    exchange(first, second);

    const order = idsOf(first.page.listElements());
    expect(idsOf(second.page.listElements())).toEqual(order);
    expect(order[0]).toBe(base);
    // Each replica's own strokes keep the order they were drawn in.
    const positionOf = (id: ElementId | undefined): number => order.indexOf(id as ElementId);
    expect(positionOf(fromFirst[0])).toBeLessThan(positionOf(fromFirst[1]));
    expect(positionOf(fromSecond[0])).toBeLessThan(positionOf(fromSecond[1]));
  });
});

describe('loading', () => {
  it('reports a whole loaded page as one remote change', () => {
    const author = createReplica();
    const ids = [
      ...author.page.addStrokes([penStroke(), penStroke({ y: 10 })]),
      author.page.addTextBlock(textBlock('text')),
      author.page.addImage(image()),
    ];
    author.page.setPaper('ruled');
    author.page.removeElements([ids[1] as ElementId]);

    const reader = createPageDocument(author.page.pageId);
    const events = probe(reader);
    reader.applyUpdateBatches([author.produced.slice(0, 2), author.produced.slice(2)]);

    expect(events.changes).toHaveLength(1);
    expect(events.changes[0]).toMatchObject({
      origin: 'remote',
      updated: [],
      removed: [],
      paperChanged: true,
    });
    expect(new Set(events.changes[0]?.added)).toEqual(new Set(ids.filter((id) => id !== ids[1])));
    expect(events.updates).toEqual([]);
    expect(reader.canUndo).toBe(false);
    expect(describePage(reader)).toEqual(describePage(author.page));
  });

  it('holds updates that arrive before their dependencies, then applies them', () => {
    const author = createReplica();
    const id = author.page.addStroke(penStroke());
    author.page.setStrokeStyle([id], { width: 6 });

    const reader = createPageDocument();
    reader.applyUpdateBatches([author.produced.slice(1)]);
    expect(reader.hasPendingUpdates).toBe(true);
    expect(reader.elementCount).toBe(0);
    reader.applyUpdateBatches([author.produced.slice(0, 1)]);
    expect(reader.hasPendingUpdates).toBe(false);
    expect(strokeOf(reader, id).style.width).toBe(6);
  });

  it('opens a page of a thousand strokes quickly', () => {
    const author = createReplica();
    author.page.addStrokes(
      Array.from({ length: 1000 }, (_, index) => penStroke({ y: index, sampleCount: 60 })),
    );
    const state = author.page.encodeState();

    createPageDocument().applyUpdateBatches([[state]]); // warm up
    const reader = createPageDocument();
    const startedAt = Date.now();
    reader.applyUpdateBatches([[state]]);
    const listed = reader.listElements();
    const elapsedMs = Date.now() - startedAt;

    expect(listed).toHaveLength(1000);
    // The design budget is 100 ms on the reference device; this allows for a slow CI machine.
    expect(elapsedMs).toBeLessThan(1000);
  });
});
