import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { createSeededRandom } from '../testing/seeded-random';
import type { SeededRandom } from '../testing/seeded-random';
import {
  LOCAL_ORIGIN,
  REMOTE_ORIGIN,
  YjsReplication,
  changeOriginOf,
  createYjsDocument,
} from './yjs-replication';

interface Replica {
  readonly document: Y.Doc;
  readonly replication: YjsReplication;
  /** Every update this instance produced, in order — what its segment would hold. */
  readonly produced: Uint8Array[];
}

function createReplica(): Replica {
  const document = createYjsDocument();
  const replication = new YjsReplication(document);
  const produced: Uint8Array[] = [];
  replication.onLocalUpdate((update) => produced.push(update));
  return { document, replication, produced };
}

function loadReplica(batches: readonly (readonly Uint8Array[])[]): Replica {
  const replica = createReplica();
  replica.replication.applyUpdateBatches(batches);
  return replica;
}

function edit(replica: Replica, mutate: (document: Y.Doc) => void): void {
  replica.document.transact(() => mutate(replica.document), LOCAL_ORIGIN);
}

function shuffled<Value>(values: readonly Value[], random: SeededRandom): Value[] {
  const result = [...values];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const other = random.integer(index + 1);
    [result[index], result[other]] = [result[other] as Value, result[index] as Value];
  }
  return result;
}

function contentOf(document: Y.Doc): unknown {
  return {
    elements: document.getMap('elements').toJSON(),
    text: document.getText('text').toString(),
  };
}

/**
 * Two replicas that each see the other's edit before making their own, so every update depends
 * on the other replica's previous one: the worst case for loading segment by segment.
 */
function crossDependentHistory(rounds: number): [Uint8Array[], Uint8Array[]] {
  const first = createReplica();
  const second = createReplica();
  for (let round = 0; round < rounds; round += 1) {
    edit(first, (document) => {
      const text = document.getText('text');
      text.insert(text.length, 'a');
    });
    second.replication.applyUpdateBatches([first.produced.slice(-1)]);
    edit(second, (document) => {
      const text = document.getText('text');
      text.insert(text.length, 'b');
    });
    first.replication.applyUpdateBatches([second.produced.slice(-1)]);
  }
  return [first.produced, second.produced];
}

function millisecondsToLoad(batches: readonly (readonly Uint8Array[])[]): number {
  let best = Number.POSITIVE_INFINITY;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const replica = createReplica();
    const startedAt = Date.now();
    replica.replication.applyUpdateBatches(batches);
    best = Math.min(best, Date.now() - startedAt);
    expect(replica.replication.hasPendingUpdates).toBe(false);
    replica.document.destroy();
  }
  return best;
}

describe('changeOriginOf', () => {
  it('names the three origins', () => {
    const document = createYjsDocument();
    const map = document.getMap('elements');
    const undoManager = new Y.UndoManager(map, { trackedOrigins: new Set([LOCAL_ORIGIN]) });
    const origins: string[] = [];
    document.on('afterTransaction', (transaction: Y.Transaction) => {
      if (transaction.changed.size > 0) {
        origins.push(changeOriginOf(transaction));
      }
    });

    document.transact(() => map.set('a', 1), LOCAL_ORIGIN);
    undoManager.undo();
    const other = createReplica();
    edit(other, (otherDocument) => otherDocument.getMap('elements').set('b', 2));
    new YjsReplication(document).applyUpdateBatches([other.produced]);
    document.transact(() => map.set('c', 3), { some: 'editor binding' });

    expect(origins).toEqual(['local', 'history', 'remote', 'local']);
  });
});

describe('YjsReplication.onLocalUpdate', () => {
  it('forwards local and undo updates, but not remote ones', () => {
    const replica = createReplica();
    const undoManager = new Y.UndoManager(replica.document.getMap('elements'), {
      trackedOrigins: new Set([LOCAL_ORIGIN]),
    });
    edit(replica, (document) => document.getMap('elements').set('a', 1));
    expect(replica.produced).toHaveLength(1);
    undoManager.undo();
    expect(replica.produced).toHaveLength(2);

    const other = createReplica();
    edit(other, (document) => document.getMap('elements').set('b', 2));
    replica.replication.applyUpdateBatches([other.produced]);
    expect(replica.produced).toHaveLength(2);
    expect(replica.document.getMap('elements').get('b')).toBe(2);
  });

  it('delivers an update to every listener even if one of them throws', () => {
    const replica = createReplica();
    const unsubscribe = replica.replication.onLocalUpdate(() => {
      throw new Error('listener failed');
    });
    const seenAfter: Uint8Array[] = [];
    replica.replication.onLocalUpdate((update) => seenAfter.push(update));

    expect(() => edit(replica, (document) => document.getMap('elements').set('a', 1))).toThrow(
      'listener failed',
    );
    expect(replica.produced).toHaveLength(1);
    expect(seenAfter).toHaveLength(1);
    unsubscribe();
  });

  it('stops forwarding after unsubscribe and after destroy', () => {
    const document = createYjsDocument();
    const replication = new YjsReplication(document);
    const seen: Uint8Array[] = [];
    const unsubscribe = replication.onLocalUpdate((update) => seen.push(update));
    const alsoSeen: Uint8Array[] = [];
    replication.onLocalUpdate((update) => alsoSeen.push(update));

    document.transact(() => document.getMap('elements').set('a', 1), LOCAL_ORIGIN);
    unsubscribe();
    document.transact(() => document.getMap('elements').set('a', 2), LOCAL_ORIGIN);
    replication.destroy();
    document.transact(() => document.getMap('elements').set('a', 3), LOCAL_ORIGIN);

    expect(seen).toHaveLength(1);
    expect(alsoSeen).toHaveLength(2);
  });
});

describe('YjsReplication.applyUpdateBatches', () => {
  it('applies every batch in one transaction', () => {
    const [first, second] = crossDependentHistory(50);
    const replica = createReplica();
    let transactions = 0;
    replica.document.on('afterTransaction', () => {
      transactions += 1;
    });
    replica.replication.applyUpdateBatches([first, second]);
    expect(transactions).toBe(1);
    expect(replica.document.getText('text').toString()).toBe('ab'.repeat(50));
    expect(replica.produced).toHaveLength(0);
  });

  it('is idempotent and independent of order', () => {
    const [first, second] = crossDependentHistory(40);
    const random = createSeededRandom(11);
    const expected = 'ab'.repeat(40);
    for (let round = 0; round < 10; round += 1) {
      const updates = shuffled([...first, ...second, ...first.slice(0, 10)], random);
      const cut = random.integer(updates.length);
      const replica = createReplica();
      replica.replication.applyUpdateBatches([updates.slice(0, cut)]);
      replica.replication.applyUpdateBatches([updates.slice(cut), updates.slice(0, 5)]);
      expect(replica.document.getText('text').toString()).toBe(expected);
      expect(replica.replication.hasPendingUpdates).toBe(false);
    }
  });

  it('holds updates whose dependencies are missing until they arrive', () => {
    const [first, second] = crossDependentHistory(20);
    const replica = createReplica();
    replica.replication.applyUpdateBatches([second]);
    expect(replica.replication.hasPendingUpdates).toBe(true);
    expect(replica.document.getText('text').toString()).toBe('');

    // The held updates are part of the state, so nothing is lost if this is saved now.
    const resumed = loadReplica([[replica.replication.encodeState()], first]);
    expect(resumed.document.getText('text').toString()).toBe('ab'.repeat(20));

    replica.replication.applyUpdateBatches([first]);
    expect(replica.replication.hasPendingUpdates).toBe(false);
    expect(replica.document.getText('text').toString()).toBe('ab'.repeat(20));
  });

  it('holds a deletion of content that has not arrived', () => {
    const author = createReplica();
    edit(author, (document) => document.getText('text').insert(0, 'hello'));
    const eraser = loadReplica([author.produced]);
    edit(eraser, (document) => document.getText('text').delete(0, 5));

    const replica = createReplica();
    replica.replication.applyUpdateBatches([eraser.produced]);
    expect(replica.replication.hasPendingUpdates).toBe(true);
    replica.replication.applyUpdateBatches([author.produced]);
    expect(replica.replication.hasPendingUpdates).toBe(false);
    expect(replica.document.getText('text').toString()).toBe('');
  });

  it('skips bytes that are not updates and still loads the rest', () => {
    const [first, second] = crossDependentHistory(10);
    const garbage = new Uint8Array([0xff, 0xff, 0xff, 0xff, 0x07, 0x01, 0x02]);
    const truncated = (first[3] ?? new Uint8Array(0)).slice(0, 5);
    const replica = createReplica();
    expect(() =>
      replica.replication.applyUpdateBatches([
        [...first.slice(0, 5), garbage, ...first.slice(5)],
        [garbage],
        [new Uint8Array(0), ...second, truncated],
        [],
      ]),
    ).not.toThrow();
    expect(replica.document.getText('text').toString()).toBe('ab'.repeat(10));
  });

  it('still loads the rest of a batch when one update folds but cannot be applied', () => {
    // A real update with one byte changed: Yjs merges it without complaint and then fails to
    // apply the merged result.
    const unappliable = new Uint8Array([
      0, 0, 6, 224, 213, 233, 193, 12, 2, 3, 2, 0, 4, 0, 7, 39, 0, 40, 0, 39, 0, 4, 21, 16, 101,
      108, 101, 109, 101, 110, 116, 115, 120, 107, 116, 104, 101, 108, 108, 111, 8, 65, 1, 5, 3, 1,
      0, 0, 2, 1, 2, 1, 1, 1, 4, 0, 125, 1, 0,
    ]);
    const [first, second] = crossDependentHistory(10);
    const folded = Y.mergeUpdatesV2([...first, unappliable]);
    expect(() => Y.applyUpdateV2(createYjsDocument(), folded)).toThrow();

    const replica = createReplica();
    replica.replication.applyUpdateBatches([[...first, unappliable], second]);
    expect(replica.document.getText('text').toString()).toBe('ab'.repeat(10));
    expect(replica.replication.isEquivalentTo([...first, ...second, unappliable])).toBe(true);
  });

  it('loads 2 × 8000 cross-dependent updates within the budget, in linear time', () => {
    const [smallFirst, smallSecond] = crossDependentHistory(2000);
    const [largeFirst, largeSecond] = crossDependentHistory(8000);
    millisecondsToLoad([smallFirst, smallSecond]); // warm up the JIT

    const smallMs = millisecondsToLoad([smallSecond, smallFirst]);
    const largeMs = Math.max(
      millisecondsToLoad([largeFirst, largeSecond]),
      millisecondsToLoad([largeSecond, largeFirst]),
    );

    // The design budget is 500 ms on the reference device (it measures about 100 ms here); CI
    // machines get a generous margin. Applying the same updates one by one takes over 10 s.
    expect(largeMs).toBeLessThan(2500);
    // Four times the updates must cost about four times as much; quadratic would be sixteen.
    expect(largeMs).toBeLessThan(10 * Math.max(smallMs, 15));
  }, 120_000);
});

describe('YjsReplication.encodeState', () => {
  it('captures the whole document as one update', () => {
    const [first, second] = crossDependentHistory(30);
    const original = loadReplica([first, second]);
    const copy = loadReplica([[original.replication.encodeState()]]);
    expect(copy.document.getText('text').toString()).toBe('ab'.repeat(30));
    expect(copy.replication.isEquivalentTo([original.replication.encodeState()])).toBe(true);
  });
});

// ── Compaction ────────────────────────────────────────────────────────────────────────────────

/** A device in the compaction histories: sessions come and go, the segments it wrote stay. */
interface Device {
  session: Replica;
  /** Closed segments of earlier sessions; the live session's updates are `session.produced`. */
  readonly closedSegments: Uint8Array[][];
  /** Segments received from other devices so far (shared array objects, compared by identity). */
  readonly received: Set<readonly Uint8Array[]>;
}

function randomId(random: SeededRandom): string {
  return `e${random.integer(1_000_000).toString(36)}`;
}

function randomEdit(document: Y.Doc, random: SeededRandom): void {
  const elements = document.getMap<Y.Map<unknown>>('elements');
  const ids = [...elements.keys()];
  const existing = ids.length > 0 ? elements.get(random.pick(ids)) : undefined;
  const choice = random.next();
  if (existing === undefined || choice < 0.3) {
    const element = new Y.Map<unknown>();
    element.set('kind', random.pick(['stroke', 'text']));
    element.set('samples', new Uint8Array(random.integer(40)));
    element.set('body', new Y.Text('hello'));
    element.set('cuts', new Y.Map());
    elements.set(randomId(random), element);
  } else if (choice < 0.5) {
    elements.delete(random.pick(ids));
  } else if (choice < 0.65) {
    existing.set('transform', [1, 0, 0, 1, random.integer(100), random.integer(100)]);
  } else if (choice < 0.8) {
    const body = existing.get('body');
    if (body instanceof Y.Text) {
      const index = random.integer(body.length + 1);
      if (random.chance(0.6) || body.length === 0) {
        body.insert(index, random.pick(['x', 'yy', 'zzz']));
      } else {
        body.delete(Math.min(index, body.length - 1), 1);
      }
    }
  } else if (choice < 0.9) {
    const cuts = existing.get('cuts');
    if (cuts instanceof Y.Map) {
      cuts.set(randomId(random), [random.integer(5), 5 + random.integer(5)]);
    }
  } else {
    const text = document.getText('text');
    if (text.length > 4 && random.chance(0.5)) {
      text.delete(random.integer(text.length - 2), 2);
    } else {
      text.insert(random.integer(text.length + 1), 'note ');
    }
  }
}

function segmentsOf(device: Device): Uint8Array[][] {
  return [...device.closedSegments, device.session.produced];
}

/** Ends the device's session and starts a new one from everything it has on disk. */
function restart(device: Device): void {
  if (device.session.produced.length > 0) {
    device.closedSegments.push(device.session.produced);
  }
  device.session.document.destroy();
  device.session = loadReplica([...device.closedSegments, ...device.received]);
}

function deliver(from: Device, to: Device, random: SeededRandom): void {
  for (const segment of segmentsOf(from)) {
    if (random.chance(0.7)) {
      // The live session's segment is delivered as it is now; later appends arrive later.
      const delivered = segment === from.session.produced ? [...segment] : segment;
      to.received.add(delivered);
      to.session.replication.applyUpdateBatches([delivered]);
    }
  }
}

function runHistory(devices: readonly Device[], steps: number, random: SeededRandom): void {
  for (let step = 0; step < steps; step += 1) {
    const device = random.pick(devices);
    const choice = random.next();
    if (choice < 0.7) {
      edit(device.session, (document) => randomEdit(document, random));
    } else if (choice < 0.93) {
      deliver(random.pick(devices), device, random);
    } else {
      restart(device);
    }
  }
}

function expectCompactionToBeEquivalent(
  compacting: Device,
  others: readonly Device[],
  random: SeededRandom,
): Uint8Array {
  // Compaction happens on a fully loaded document: read every segment there is.
  restart(compacting);
  const foreignSegments = others.flatMap((device) => segmentsOf(device).map((s) => [...s]));
  compacting.session.replication.applyUpdateBatches(foreignSegments);
  const live = compacting.session;
  expect(live.replication.hasPendingUpdates).toBe(false);

  // S: some of this device's closed segments. The rest of its own stay as they are.
  const superseded = compacting.closedSegments.filter(() => random.chance(0.7));
  const kept = compacting.closedSegments.filter((segment) => !superseded.includes(segment));
  const snapshot = live.replication.encodeStateAuthoredIn(superseded.flat());
  const remaining = [...kept.flat(), ...foreignSegments.flat()];

  expect(live.replication.isEquivalentTo([snapshot, ...remaining])).toBe(true);
  // Loaded from the new files in any order, with the old ones partly still around.
  const leftovers = superseded.flat().filter(() => random.chance(0.3));
  const rebuilt = loadReplica([shuffled([...remaining, snapshot, ...leftovers], random)]);
  expect(rebuilt.replication.hasPendingUpdates).toBe(false);
  expect(contentOf(rebuilt.document)).toEqual(contentOf(live.document));
  expect(rebuilt.replication.isEquivalentTo([live.replication.encodeState()])).toBe(true);
  rebuilt.document.destroy();

  // The snapshot takes the place of the segments it supersedes.
  compacting.closedSegments.length = 0;
  compacting.closedSegments.push(...kept, [snapshot]);
  return snapshot;
}

describe('compaction', () => {
  it('rebuilds the same document from the snapshot and every other update', () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const random = createSeededRandom(seed);
      const devices: Device[] = [0, 1, 2].map(() => ({
        session: createReplica(),
        closedSegments: [],
        received: new Set(),
      }));

      runHistory(devices, 120, random);
      const [first, second, third] = devices as [Device, Device, Device];
      expectCompactionToBeEquivalent(first, [second, third], random);

      // A second generation: the earlier snapshot is itself compacted, and another device
      // compacts segments that the first one's updates depend on.
      runHistory(devices, 80, random);
      expectCompactionToBeEquivalent(second, [first, third], random);
      expectCompactionToBeEquivalent(first, [second, third], random);

      // Every device, loading whatever files now exist, arrives at the same document.
      const allSegments = devices.flatMap(segmentsOf);
      const reference = loadReplica(allSegments);
      const reordered = loadReplica(shuffled(allSegments, random));
      expect(reference.replication.hasPendingUpdates).toBe(false);
      expect(contentOf(reordered.document)).toEqual(contentOf(reference.document));
    }
  });

  it('drops deleted content from the snapshot', () => {
    const replica = createReplica();
    edit(replica, (document) => document.getText('text').insert(0, 'secret '.repeat(200)));
    edit(replica, (document) => document.getText('text').delete(0, 7 * 200));
    edit(replica, (document) => document.getText('text').insert(0, 'kept'));

    const snapshot = replica.replication.encodeStateAuthoredIn(replica.produced);
    expect(snapshot.length).toBeLessThan(100);
    expect(replica.replication.isEquivalentTo([snapshot])).toBe(true);
    expect(
      loadReplica([[snapshot]])
        .document.getText('text')
        .toString(),
    ).toBe('kept');
  });

  it('encodes only the authors of the given updates, plus the full delete set', () => {
    const author = createReplica();
    edit(author, (document) => document.getText('text').insert(0, 'from the author. '));
    const other = loadReplica([author.produced]);
    edit(other, (document) => {
      const text = document.getText('text');
      text.insert(text.length, 'from the other.');
      text.delete(0, 5);
    });
    author.replication.applyUpdateBatches([other.produced]);

    const snapshot = author.replication.encodeStateAuthoredIn(author.produced);
    const meta = Y.parseUpdateMetaV2(snapshot);
    expect([...meta.from.keys()]).toEqual([author.document.clientID]);

    // On its own the snapshot already carries the other replica's deletion.
    expect(
      loadReplica([[snapshot]])
        .document.getText('text')
        .toString(),
    ).toBe('the author. ');
    expect(author.replication.isEquivalentTo([snapshot])).toBe(false);
    expect(author.replication.isEquivalentTo([snapshot, ...other.produced])).toBe(true);
  });

  it('ignores bytes that are not updates when choosing authors', () => {
    const replica = createReplica();
    edit(replica, (document) => document.getText('text').insert(0, 'text'));
    const snapshot = replica.replication.encodeStateAuthoredIn([
      new Uint8Array([0xff, 0xff, 0xff]),
      new Uint8Array(0),
      ...replica.produced,
    ]);
    expect(replica.replication.isEquivalentTo([snapshot])).toBe(true);
  });
});

describe('YjsReplication.isEquivalentTo', () => {
  it('is false when an update is missing, extra or still waiting for a dependency', () => {
    const [first, second] = crossDependentHistory(10);
    const replica = loadReplica([first, second]);
    expect(replica.replication.isEquivalentTo([...first, ...second])).toBe(true);
    expect(replica.replication.isEquivalentTo([...second, ...first, ...first])).toBe(true);
    expect(replica.replication.isEquivalentTo([...first, ...second.slice(0, -1)])).toBe(false);
    expect(replica.replication.isEquivalentTo([...first.slice(1), ...second])).toBe(false);
    expect(replica.replication.isEquivalentTo([])).toBe(false);

    const longer = createReplica();
    longer.replication.applyUpdateBatches([first, second]);
    edit(longer, (document) => document.getText('text').insert(0, '!'));
    expect(replica.replication.isEquivalentTo([longer.replication.encodeState()])).toBe(false);
  });

  it('is false when only the delete sets differ', () => {
    const replica = createReplica();
    edit(replica, (document) => document.getText('text').insert(0, 'hello'));
    const before = replica.replication.encodeState();
    edit(replica, (document) => document.getText('text').delete(1, 2));
    expect(replica.replication.isEquivalentTo([before])).toBe(false);
    expect(replica.replication.isEquivalentTo([before, ...replica.produced.slice(-1)])).toBe(true);
  });

  it('is false while the document itself is waiting for dependencies', () => {
    const [first, second] = crossDependentHistory(5);
    const replica = loadReplica([second]);
    expect(replica.replication.hasPendingUpdates).toBe(true);
    expect(replica.replication.isEquivalentTo(second)).toBe(false);
    replica.replication.applyUpdateBatches([first]);
    expect(replica.replication.isEquivalentTo([...first, ...second])).toBe(true);
  });

  it('leaves the document untouched', () => {
    const replica = createReplica();
    edit(replica, (document) => document.getText('text').insert(0, 'hello'));
    const producedBefore = replica.produced.length;
    replica.replication.isEquivalentTo(replica.produced);
    expect(replica.produced).toHaveLength(producedBefore);
    expect(replica.document.getText('text').toString()).toBe('hello');
  });

  it('reports REMOTE_ORIGIN transactions as remote', () => {
    const document = createYjsDocument();
    let origin: unknown;
    document.on('afterTransaction', (transaction: Y.Transaction) => {
      origin = transaction.origin;
    });
    const [first] = crossDependentHistory(1);
    new YjsReplication(document).applyUpdateBatches([first]);
    expect(origin).toBe(REMOTE_ORIGIN);
  });
});
