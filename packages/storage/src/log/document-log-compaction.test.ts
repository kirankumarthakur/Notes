import type { ReplicaId } from '@inkleaf/core';
import { parseReplicaId } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import { MemoryFileSystem } from '../file-system/memory-file-system';
import type { NotebookFileSystem } from '../file-system/notebook-file-system';
import { NotebookStorageError } from '../file-system/notebook-file-system';
import { MemoryReplicaJournal } from '../journal/memory-replica-journal';
import type { ReplicaJournal } from '../journal/replica-journal';
import { fileNameOfPath, parseSegmentFileName } from '../layout';
import { CountingFileSystem } from '../testing/counting-file-system';
import { GrowOnlySetDocument } from '../testing/grow-only-set-document';
import { interceptCalls } from '../testing/intercept-calls';
import { loadSetDocument } from '../testing/log-test-support';
import { ManualTimers } from '../testing/manual-timers';
import type { SeededRandom } from '../testing/seeded-random';
import { createSeededRandom } from '../testing/seeded-random';
import type { CompactionResult, DocumentLogOptions } from './document-log';
import { DocumentLog } from './document-log';
import {
  createSegmentDecoderState,
  decodeSegment,
  decodeSupersedesPayload,
  encodeUpdateRecord,
  RECORD_TYPE_SEAL,
  RECORD_TYPE_SUPERSEDES,
  RECORD_TYPE_UPDATE,
} from './segment-codec';
import { SupersessionScanner } from './supersession-scanner';

const DIRECTORY = 'pages/0123456789abcdef';
const REPLICA_A = parseReplicaId('aaaaaaaaaaaaaaaa');
const REPLICA_B = parseReplicaId('bbbbbbbbbbbbbbbb');
const DAY_MS = 24 * 60 * 60 * 1000;

/** One replica: its journal, and sessions that each get a fresh document like a page reopened. */
class Replica {
  private sessionCount = 0;

  constructor(
    readonly name: string,
    readonly fileSystem: NotebookFileSystem,
    readonly timers: ManualTimers,
    readonly journal: MemoryReplicaJournal,
    private readonly options: DocumentLogOptions = {},
  ) {}

  /** Opens the document as the app does: close what earlier sessions left open, load, subscribe. */
  async open(
    fileSystem: NotebookFileSystem = this.fileSystem,
    journal: ReplicaJournal = this.journal,
  ): Promise<{ document: GrowOnlySetDocument; log: DocumentLog }> {
    await this.journal.closeOpenSegments();
    this.sessionCount += 1;
    const log = new DocumentLog(fileSystem, journal, DIRECTORY, {
      now: this.timers.now,
      scheduleTimeout: this.timers.scheduleTimeout,
      ...this.options,
    });
    const document = new GrowOnlySetDocument(`${this.name}-session-${this.sessionCount}`);
    document.applyUpdateBatches(await log.readAll());
    document.onLocalUpdate((update) => log.append(update));
    return { document, log };
  }

  /** One whole session: open, edit, close cleanly. */
  async edit(change: (document: GrowOnlySetDocument) => void): Promise<void> {
    const { document, log } = await this.open();
    change(document);
    await log.close();
  }

  /** Opens the document, compacts, closes. */
  async compact(): Promise<CompactionResult> {
    const { document, log } = await this.open();
    const result = await log.compact(document);
    await log.close();
    return result;
  }

  async prune(): Promise<string[]> {
    const { log } = await this.open();
    const removed = await log.pruneSuperseded();
    await log.close();
    return removed;
  }
}

interface World {
  readonly fileSystem: MemoryFileSystem;
  readonly timers: ManualTimers;
  readonly replicaA: Replica;
  readonly replicaB: Replica;
}

function createWorld(options: DocumentLogOptions = {}): World {
  const fileSystem = new MemoryFileSystem();
  const timers = new ManualTimers();
  const createReplica = (name: string, replicaId: ReplicaId): Replica =>
    new Replica(name, fileSystem, timers, new MemoryReplicaJournal(replicaId), options);
  return {
    fileSystem,
    timers,
    replicaA: createReplica('a', REPLICA_A),
    replicaB: createReplica('b', REPLICA_B),
  };
}

/** Three sessions of replica A and one of replica B, with some content removed again. */
async function writeHistory(world: World): Promise<void> {
  await world.replicaA.edit((document) => {
    document.add('a-one');
    document.add('a-two');
  });
  await world.replicaB.edit((document) => {
    document.add('b-one');
    document.remove('a-session-1', 0);
  });
  await world.replicaA.edit((document) => {
    document.add('a-three');
    document.add('a-four, removed below');
  });
  await world.replicaA.edit((document) => {
    document.add('a-five');
    document.remove('a-session-2', 1);
  });
}

const HISTORY_VALUES = ['a-two', 'a-three', 'a-five', 'b-one'];

const listPaths = async (fileSystem: NotebookFileSystem): Promise<string[]> =>
  (await fileSystem.list(`${DIRECTORY}/`)).map((entry) => entry.path).sort();

const replicaOf = (path: string): ReplicaId | undefined =>
  parseSegmentFileName(fileNameOfPath(path))?.replicaId;

const kindOf = (path: string): string | undefined =>
  parseSegmentFileName(fileNameOfPath(path))?.kind;

async function decodeFile(fileSystem: NotebookFileSystem, path: string) {
  const bytes = (await fileSystem.read(path)) ?? new Uint8Array(0);
  return decodeSegment(bytes, createSegmentDecoderState());
}

describe('DocumentLog.compact', () => {
  it('writes one snapshot that names this replica’s closed segments, and deletes nothing', async () => {
    const world = createWorld();
    await writeHistory(world);
    const before = await loadSetDocument(world.fileSystem, DIRECTORY);
    const pathsBefore = await listPaths(world.fileSystem);
    const ownPathsBefore = pathsBefore.filter((path) => replicaOf(path) === REPLICA_A);

    const result = await world.replicaA.compact();

    if (result.status !== 'compacted') {
      throw new Error(`expected a compaction, got ${JSON.stringify(result)}`);
    }
    expect([...result.supersededPaths].sort()).toEqual(ownPathsBefore);
    expect(kindOf(result.snapshotPath)).toBe('snapshot');
    expect(replicaOf(result.snapshotPath)).toBe(REPLICA_A);
    expect(parseSegmentFileName(fileNameOfPath(result.snapshotPath))?.segmentNumber).toBe(4);
    expect(await listPaths(world.fileSystem)).toEqual([...pathsBefore, result.snapshotPath].sort());

    const snapshot = await decodeFile(world.fileSystem, result.snapshotPath);
    expect(snapshot.records.map((record) => record.type)).toEqual([
      RECORD_TYPE_SUPERSEDES,
      RECORD_TYPE_UPDATE,
      RECORD_TYPE_SEAL,
    ]);
    expect(
      decodeSupersedesPayload(snapshot.records[0]?.payload ?? new Uint8Array(0)).sort(),
    ).toEqual(ownPathsBefore.map(fileNameOfPath));

    const after = await loadSetDocument(world.fileSystem, DIRECTORY);
    expect(after.equals(before)).toBe(true);
    expect(after.values().sort()).toEqual([...HISTORY_VALUES].sort());
  });

  it('marks the superseded segments in the journal and journals the snapshot first', async () => {
    const world = createWorld();
    await writeHistory(world);
    const journalledBeforeFile: boolean[] = [];
    const observed = interceptCalls<NotebookFileSystem>(
      world.fileSystem,
      async (methodName, parameters) => {
        const path = parameters[0] as string;
        if (methodName === 'append' && path.endsWith('.isnap')) {
          const journalled = await world.replicaA.journal.listSegments(DIRECTORY);
          journalledBeforeFile.push(journalled.some((entry) => entry.path === path));
        }
      },
    );
    const { document, log } = await world.replicaA.open(observed);
    const result = await log.compact(document);
    await log.close();

    expect(journalledBeforeFile).toEqual([true]);
    if (result.status !== 'compacted') {
      throw new Error('expected a compaction');
    }
    const journalled = await world.replicaA.journal.listSegments(DIRECTORY);
    for (const entry of journalled) {
      const isSuperseded = result.supersededPaths.includes(entry.path);
      expect(entry.supersededAtMs, entry.path).toBe(isSuperseded ? world.timers.now() : null);
      expect(entry.isClosed).toBe(true);
    }
    expect(journalled.map((entry) => entry.path)).toContain(result.snapshotPath);
  });

  it('lets a reader skip the superseded segments entirely', async () => {
    const world = createWorld();
    await writeHistory(world);
    const result = await world.replicaA.compact();
    if (result.status !== 'compacted') {
      throw new Error('expected a compaction');
    }
    const counting = new CountingFileSystem(world.fileSystem);
    const document = await loadSetDocument(counting, DIRECTORY);

    expect(document.values().sort()).toEqual([...HISTORY_VALUES].sort());
    for (const path of result.supersededPaths) {
      expect(counting.readPaths).not.toContain(path);
    }
    expect(counting.readPaths).toContain(result.snapshotPath);
  });

  it('drops removed content from the snapshot but keeps the removals', async () => {
    const world = createWorld();
    await writeHistory(world);
    const result = await world.replicaA.compact();
    if (result.status !== 'compacted') {
      throw new Error('expected a compaction');
    }
    const snapshot = await decodeFile(world.fileSystem, result.snapshotPath);
    const replacement = new TextDecoder().decode(snapshot.records[1]?.payload);
    expect(replacement).not.toContain('removed below');
    expect(replacement).not.toContain('a-one');
    expect(replacement).toContain('a-two');
    // b-one was authored by the other replica: it stays in that replica's own segment.
    expect(replacement).not.toContain('b-one');

    // Even with only the snapshot left, the removed entries stay removed.
    const onlySnapshot = new MemoryFileSystem();
    await onlySnapshot.append(
      result.snapshotPath,
      (await world.fileSystem.read(result.snapshotPath)) ?? new Uint8Array(0),
    );
    const fromSnapshot = await loadSetDocument(onlySnapshot, DIRECTORY);
    expect(fromSnapshot.values().sort()).toEqual(['a-five', 'a-three', 'a-two']);
  });

  it('compacts only segments in its own journal, whatever their file names say', async () => {
    const world = createWorld();
    await writeHistory(world);
    // The journal was lost: a new one, even with the same replica id, entitles to nothing old.
    const amnesiac = new Replica(
      'a-again',
      world.fileSystem,
      world.timers,
      new MemoryReplicaJournal(REPLICA_A),
    );
    expect(await amnesiac.compact()).toEqual({ status: 'skipped', reason: 'nothing-to-compact' });

    await amnesiac.edit((document) => document.add('after the loss'));
    const pathsBefore = await listPaths(world.fileSystem);
    const result = await amnesiac.compact();
    if (result.status !== 'compacted') {
      throw new Error('expected a compaction');
    }
    expect(result.supersededPaths).toHaveLength(1);
    expect(await listPaths(world.fileSystem)).toHaveLength(pathsBefore.length + 1);
    const document = await loadSetDocument(world.fileSystem, DIRECTORY);
    expect(document.values().sort()).toEqual([...HISTORY_VALUES, 'after the loss'].sort());
  });

  it('includes what the session itself wrote, flushing and sealing first', async () => {
    const world = createWorld();
    await writeHistory(world);
    const { document, log } = await world.replicaA.open();
    document.add('unsaved when compaction starts');

    const result = await log.compact(document);
    expect(result.status).toBe('compacted');
    expect(log.status).toEqual({ state: 'saved' });

    // Later writes of the same session go to a new segment, outside the snapshot.
    document.add('after compaction');
    await log.close();
    const paths = await listPaths(world.fileSystem);
    const last = paths.filter((path) => replicaOf(path) === REPLICA_A).at(-1) ?? '';
    expect(kindOf(last)).toBe('log');
    expect(result.status === 'compacted' && result.supersededPaths.includes(last)).toBe(false);

    const loaded = await loadSetDocument(world.fileSystem, DIRECTORY);
    expect(loaded.equals(document)).toBe(true);
    expect(loaded.values()).toContain('unsaved when compaction starts');
    expect(loaded.values()).toContain('after compaction');
  });

  it('leaves alone a segment that another live session of this replica is still writing', async () => {
    const world = createWorld();
    await writeHistory(world);
    // Two tabs of one browser profile: one journal, two sessions. The first tab is mid-session.
    const firstTab = await world.replicaA.open();
    firstTab.document.add('first tab, before the other compacts');
    await firstTab.log.flush();
    const openPath = (await world.replicaA.journal.listSegments(DIRECTORY)).find(
      (entry) => !entry.isClosed,
    )?.path;

    const secondTabLog = new DocumentLog(world.fileSystem, world.replicaA.journal, DIRECTORY, {
      now: world.timers.now,
      scheduleTimeout: world.timers.scheduleTimeout,
    });
    const secondTabDocument = new GrowOnlySetDocument('second-tab');
    secondTabDocument.applyUpdateBatches(await secondTabLog.readAll());
    const result = await secondTabLog.compact(secondTabDocument);
    await secondTabLog.close();
    if (result.status !== 'compacted') {
      throw new Error('expected a compaction');
    }
    expect(openPath).toBeDefined();
    expect(result.supersededPaths).not.toContain(openPath);

    // What the first tab writes afterwards lands in a file nobody has superseded.
    firstTab.document.add('first tab, after the other compacted');
    await firstTab.log.close();
    await world.timers.advance(8 * DAY_MS);
    await world.replicaA.prune();
    const loaded = await loadSetDocument(world.fileSystem, DIRECTORY);
    expect(loaded.values()).toContain('first tab, before the other compacts');
    expect(loaded.values()).toContain('first tab, after the other compacted');
    expect(loaded.equals(firstTab.document)).toBe(true);
  });

  it('compacts an earlier snapshot together with newer segments', async () => {
    const world = createWorld();
    await writeHistory(world);
    const first = await world.replicaA.compact();
    await world.replicaA.edit((document) => document.add('a-six'));
    const second = await world.replicaA.compact();
    if (first.status !== 'compacted' || second.status !== 'compacted') {
      throw new Error('expected two compactions');
    }
    expect(second.supersededPaths).toContain(first.snapshotPath);
    for (const path of first.supersededPaths) {
      expect(second.supersededPaths).not.toContain(path);
    }
    const document = await loadSetDocument(world.fileSystem, DIRECTORY);
    expect(document.values().sort()).toEqual([...HISTORY_VALUES, 'a-six'].sort());
  });

  it('has nothing to do for an empty document or a lone snapshot', async () => {
    const world = createWorld();
    expect(await world.replicaA.compact()).toEqual({
      status: 'skipped',
      reason: 'nothing-to-compact',
    });
    await writeHistory(world);
    expect((await world.replicaA.compact()).status).toBe('compacted');
    const pathsAfterFirst = await listPaths(world.fileSystem);
    expect(await world.replicaA.compact()).toEqual({
      status: 'skipped',
      reason: 'nothing-to-compact',
    });
    expect(await listPaths(world.fileSystem)).toEqual(pathsAfterFirst);
  });

  it('refuses while the document waits for updates it depends on', async () => {
    const world = createWorld();
    await writeHistory(world);
    const { document, log } = await world.replicaA.open();
    const elsewhere = new GrowOnlySetDocument('elsewhere');
    elsewhere.add('first');
    // Only the second update arrives: it depends on the first.
    document.applyUpdateBatches([[elsewhere.add('second')]]);
    expect(document.hasPendingUpdates).toBe(true);

    expect(await log.compact(document)).toEqual({ status: 'skipped', reason: 'pending-updates' });
    expect((await listPaths(world.fileSystem)).some((path) => kindOf(path) === 'snapshot')).toBe(
      false,
    );
    await log.close();
  });

  it('refuses when one of its segments is corrupt', async () => {
    const world = createWorld();
    await writeHistory(world);
    const [ownPath] = (await listPaths(world.fileSystem)).filter(
      (path) => replicaOf(path) === REPLICA_A,
    );
    const bytes = (await world.fileSystem.read(ownPath ?? '')) as Uint8Array;
    bytes[12] = (bytes[12] ?? 0) ^ 0xff;
    await world.fileSystem.writeAtomic(ownPath ?? '', bytes);

    const { document, log } = await world.replicaA.open();
    expect(await log.compact(document)).toEqual({ status: 'skipped', reason: 'corrupt-segment' });
    await log.close();
    expect((await listPaths(world.fileSystem)).some((path) => kindOf(path) === 'snapshot')).toBe(
      false,
    );
  });

  it('is not stopped by corruption in another replica’s segment', async () => {
    const world = createWorld();
    await writeHistory(world);
    const [foreignPath] = (await listPaths(world.fileSystem)).filter(
      (path) => replicaOf(path) === REPLICA_B,
    );
    const bytes = (await world.fileSystem.read(foreignPath ?? '')) as Uint8Array;
    await world.fileSystem.writeAtomic(foreignPath ?? '', bytes.subarray(0, bytes.length - 8));
    expect((await world.replicaA.compact()).status).toBe('compacted');
  });

  it('refuses when the document does not match what is on disk', async () => {
    const world = createWorld();
    await writeHistory(world);
    const { document, log } = await world.replicaA.open();
    // The other replica writes something this session has not read yet.
    await world.replicaB.edit((other) => other.add('not seen by the compacting session'));
    expect(await log.compact(document)).toEqual({ status: 'skipped', reason: 'not-equivalent' });

    document.applyUpdateBatches(await log.readNew());
    expect((await log.compact(document)).status).toBe('compacted');
    await log.close();
  });

  it('refuses when the document holds state that never reached the log', async () => {
    const world = createWorld();
    await writeHistory(world);
    const { document, log } = await world.replicaA.open();
    const elsewhere = new GrowOnlySetDocument('elsewhere');
    document.applyUpdateBatches([[elsewhere.add('applied from nowhere')]]);
    expect(await log.compact(document)).toEqual({ status: 'skipped', reason: 'not-equivalent' });
    await log.close();
  });

  it.each([
    ['whose author already has segments being replaced', true],
    ['whose author has written nothing yet', false],
  ])(
    'keeps an edit made while compaction scans the directory, %s',
    async (_name, hasEarlierEdit) => {
      const world = createWorld();
      await writeHistory(world);
      let document: GrowOnlySetDocument | null = null;
      let listCountdown = hasEarlierEdit ? 2 : 1;
      const editing = interceptCalls<NotebookFileSystem>(world.fileSystem, (methodName) => {
        // With an earlier edit, the first listing belongs to the flush that creates the session's
        // segment; the scan is the one after it.
        if (methodName === 'list' && document !== null) {
          listCountdown -= 1;
          if (listCountdown === 0) {
            document.add('typed during the scan');
          }
        }
      });
      const session = await world.replicaA.open(editing);
      document = session.document;
      if (hasEarlierEdit) {
        document.add('typed before');
      }

      // The edit is still buffered when the replacement is verified; it must count as content
      // that will exist outside the replaced segments, not as a discrepancy.
      const result = await session.log.compact(document);
      expect(result.status).toBe('compacted');
      expect(session.log.status).toEqual({ state: 'pending' });
      await session.log.close();
      const loaded = await loadSetDocument(world.fileSystem, DIRECTORY);
      expect(loaded.equals(document)).toBe(true);
      expect(loaded.values()).toContain('typed during the scan');
    },
  );

  it('reports a storage failure while writing the snapshot, and loses nothing', async () => {
    const world = createWorld();
    await writeHistory(world);
    const before = await loadSetDocument(world.fileSystem, DIRECTORY);
    const failing = interceptCalls<NotebookFileSystem>(
      world.fileSystem,
      (methodName, parameters) => {
        if (methodName === 'append' && (parameters[0] as string).endsWith('.isnap')) {
          throw new DOMException('full', 'QuotaExceededError');
        }
      },
    );
    const { document, log } = await world.replicaA.open(failing);
    const rejection = await log.compact(document).catch((error: unknown) => error);
    expect(rejection).toBeInstanceOf(NotebookStorageError);
    expect(rejection).toMatchObject({ reason: 'quota-exceeded' });
    await log.close();

    expect((await loadSetDocument(world.fileSystem, DIRECTORY)).equals(before)).toBe(true);
    expect((await world.replicaA.compact()).status).toBe('compacted');
    expect((await loadSetDocument(world.fileSystem, DIRECTORY)).equals(before)).toBe(true);
  });

  it('says when compaction is due: many closed segments or many update records', async () => {
    const bySegments = createWorld({ compactionSegmentThreshold: 3 });
    for (let session = 0; session < 3; session += 1) {
      await bySegments.replicaA.edit((document) => document.add(`entry ${session}`));
    }
    let opened = await bySegments.replicaA.open();
    expect(await opened.log.isCompactionDue()).toBe(false);
    await opened.log.close();
    await bySegments.replicaA.edit((document) => document.add('one more'));
    opened = await bySegments.replicaA.open();
    expect(await opened.log.isCompactionDue()).toBe(true);
    expect((await opened.log.compact(opened.document)).status).toBe('compacted');
    expect(await opened.log.isCompactionDue()).toBe(false);
    await opened.log.close();

    const byUpdates = createWorld({ compactionUpdateThreshold: 5, flushDelayMs: 0 });
    const writer = await byUpdates.replicaA.open();
    for (let update = 0; update < 6; update += 1) {
      writer.document.add(`entry ${update}`);
      await writer.log.flush();
    }
    expect(await writer.log.isCompactionDue()).toBe(false);
    await writer.log.close();
    opened = await byUpdates.replicaA.open();
    expect(await opened.log.isCompactionDue()).toBe(true);
    await opened.log.close();
    // Another replica's segments never make this replica's compaction due.
    opened = await byUpdates.replicaB.open();
    expect(await opened.log.isCompactionDue()).toBe(false);
    await opened.log.close();
  });
});

describe('supersession while both generations exist', () => {
  it('ignores a snapshot that is not complete, at every possible length', async () => {
    const world = createWorld();
    await writeHistory(world);
    const expected = await loadSetDocument(world.fileSystem, DIRECTORY);
    const result = await world.replicaA.compact();
    if (result.status !== 'compacted') {
      throw new Error('expected a compaction');
    }
    const snapshotBytes = (await world.fileSystem.read(result.snapshotPath)) as Uint8Array;

    for (let length = 0; length < snapshotBytes.length; length += 1) {
      const partial = world.fileSystem.clone();
      await partial.writeAtomic(result.snapshotPath, snapshotBytes.subarray(0, length));
      const counting = new CountingFileSystem(partial);
      const document = await loadSetDocument(counting, DIRECTORY);
      expect(document.equals(expected), `snapshot cut to ${length} bytes`).toBe(true);
      // Nothing is superseded: every old segment was read.
      for (const path of result.supersededPaths) {
        expect(counting.readPaths, `snapshot cut to ${length} bytes`).toContain(path);
      }
      const scanner = new SupersessionScanner(partial);
      expect(await scanner.findSupersededPaths(await partial.list(''))).toEqual(new Set());
    }
  });

  it('switches to the snapshot when it completes during a session, reading only its bytes', async () => {
    const world = createWorld();
    await writeHistory(world);
    const result = await world.replicaA.compact();
    if (result.status !== 'compacted') {
      throw new Error('expected a compaction');
    }
    const snapshotBytes = (await world.fileSystem.read(result.snapshotPath)) as Uint8Array;
    // Another device receives the old segments and the first half of the snapshot.
    const device = world.fileSystem.clone();
    await device.writeAtomic(result.snapshotPath, snapshotBytes.subarray(0, 40));
    const counting = new CountingFileSystem(device);
    const log = new DocumentLog(counting, new MemoryReplicaJournal(), DIRECTORY);
    const document = new GrowOnlySetDocument('device');
    document.applyUpdateBatches(await log.readAll());
    const expected = await loadSetDocument(world.fileSystem, DIRECTORY);
    expect(document.equals(expected)).toBe(true);

    await device.append(result.snapshotPath, snapshotBytes.subarray(40));
    counting.resetCounts();
    document.applyUpdateBatches(await log.readNew());
    expect(counting.readPaths).toEqual([result.snapshotPath]);
    expect(document.equals(expected)).toBe(true);
    log.destroy();
  });

  it('gives the same document from any mix of old segments, snapshot, and duplicates', async () => {
    const world = createWorld();
    await writeHistory(world);
    const expected = await loadSetDocument(world.fileSystem, DIRECTORY);
    const result = await world.replicaA.compact();
    if (result.status !== 'compacted') {
      throw new Error('expected a compaction');
    }
    const random = createSeededRandom(5);
    for (let round = 0; round < 50; round += 1) {
      // The snapshot is present; any subset of what it supersedes has already been deleted.
      const mixed = world.fileSystem.clone();
      for (const path of result.supersededPaths) {
        if (random.chance(0.5)) {
          await mixed.remove(path);
        }
      }
      expect((await loadSetDocument(mixed, DIRECTORY)).equals(expected), `round ${round}`).toBe(
        true,
      );
    }

    // Every file applied by hand, superseded ones included, twice, in random order.
    const duplicated = new GrowOnlySetDocument('duplicating reader');
    const paths = await listPaths(world.fileSystem);
    for (const path of random.shuffle([...paths, ...paths])) {
      const updates = (await decodeFile(world.fileSystem, path)).records
        .filter((record) => record.type === RECORD_TYPE_UPDATE)
        .map((record) => record.payload);
      duplicated.applyUpdateBatches([updates]);
    }
    expect(duplicated.equals(expected)).toBe(true);
  });

  it('keeps reading a superseded segment if its snapshot disappears', async () => {
    const world = createWorld();
    await writeHistory(world);
    const expected = await loadSetDocument(world.fileSystem, DIRECTORY);
    const result = await world.replicaA.compact();
    if (result.status !== 'compacted') {
      throw new Error('expected a compaction');
    }
    const log = new DocumentLog(world.fileSystem, new MemoryReplicaJournal(), DIRECTORY);
    const document = new GrowOnlySetDocument('reader');
    document.applyUpdateBatches(await log.readAll());

    await world.fileSystem.remove(result.snapshotPath);
    document.applyUpdateBatches(await log.readNew());
    expect(document.equals(expected)).toBe(true);
    const fresh = await loadSetDocument(world.fileSystem, DIRECTORY);
    expect(fresh.equals(expected)).toBe(true);
    log.destroy();
  });
});

describe('DocumentLog.pruneSuperseded', () => {
  it('deletes superseded segments only after the grace period', async () => {
    const world = createWorld();
    await writeHistory(world);
    const expected = await loadSetDocument(world.fileSystem, DIRECTORY);
    const result = await world.replicaA.compact();
    if (result.status !== 'compacted') {
      throw new Error('expected a compaction');
    }
    const pathsWithBothGenerations = await listPaths(world.fileSystem);

    expect(await world.replicaA.prune()).toEqual([]);
    await world.timers.advance(7 * DAY_MS - 1);
    expect(await world.replicaA.prune()).toEqual([]);
    expect(await listPaths(world.fileSystem)).toEqual(pathsWithBothGenerations);

    await world.timers.advance(1);
    const removed = await world.replicaA.prune();
    expect(removed.sort()).toEqual([...result.supersededPaths].sort());
    expect(await listPaths(world.fileSystem)).toEqual(
      pathsWithBothGenerations.filter((path) => !result.supersededPaths.includes(path)),
    );
    expect((await loadSetDocument(world.fileSystem, DIRECTORY)).equals(expected)).toBe(true);

    const journalled = await world.replicaA.journal.listSegments(DIRECTORY);
    expect(journalled.map((entry) => entry.path)).toEqual([result.snapshotPath]);
    expect(await world.replicaA.prune()).toEqual([]);
  });

  it('honours a custom grace period', async () => {
    const world = createWorld({ supersededGraceMs: 1_000 });
    await writeHistory(world);
    await world.replicaA.compact();
    await world.timers.advance(999);
    expect(await world.replicaA.prune()).toEqual([]);
    await world.timers.advance(1);
    expect(await world.replicaA.prune()).toHaveLength(3);
  });

  it('never deletes another replica’s segments', async () => {
    const world = createWorld();
    await writeHistory(world);
    await world.replicaA.compact();
    await world.timers.advance(30 * DAY_MS);
    expect(await world.replicaB.prune()).toEqual([]);
    const removed = await world.replicaA.prune();
    expect(removed.every((path) => replicaOf(path) === REPLICA_A)).toBe(true);
    expect((await listPaths(world.fileSystem)).some((path) => replicaOf(path) === REPLICA_B)).toBe(
      true,
    );
  });

  it('deletes nothing unless the complete snapshot is present', async () => {
    const world = createWorld();
    await writeHistory(world);
    const expected = await loadSetDocument(world.fileSystem, DIRECTORY);
    const result = await world.replicaA.compact();
    if (result.status !== 'compacted') {
      throw new Error('expected a compaction');
    }
    const snapshotBytes = (await world.fileSystem.read(result.snapshotPath)) as Uint8Array;
    await world.timers.advance(30 * DAY_MS);

    // The folder was restored to a state where the snapshot is cut short.
    await world.fileSystem.writeAtomic(result.snapshotPath, snapshotBytes.subarray(0, 30));
    expect(await world.replicaA.prune()).toEqual([]);
    // … or is missing altogether.
    await world.fileSystem.remove(result.snapshotPath);
    expect(await world.replicaA.prune()).toEqual([]);
    expect((await loadSetDocument(world.fileSystem, DIRECTORY)).equals(expected)).toBe(true);

    // The orphaned segments are compacted again rather than staying marked for ever.
    const again = await world.replicaA.compact();
    if (again.status !== 'compacted') {
      throw new Error('expected a second compaction');
    }
    expect([...again.supersededPaths].sort()).toEqual([...result.supersededPaths].sort());
    expect(await world.replicaA.prune()).toEqual([]);
    await world.timers.advance(7 * DAY_MS);
    expect((await world.replicaA.prune()).sort()).toEqual([...result.supersededPaths].sort());
    expect((await loadSetDocument(world.fileSystem, DIRECTORY)).equals(expected)).toBe(true);
  });

  it('forgets journal entries for superseded segments something else already deleted', async () => {
    const world = createWorld();
    await writeHistory(world);
    const result = await world.replicaA.compact();
    if (result.status !== 'compacted') {
      throw new Error('expected a compaction');
    }
    // A sync that held the complete snapshot deleted them right away.
    for (const path of result.supersededPaths) {
      await world.fileSystem.remove(path);
    }
    expect(await world.replicaA.prune()).toEqual([]);
    const journalled = await world.replicaA.journal.listSegments(DIRECTORY);
    expect(journalled.map((entry) => entry.path)).toEqual([result.snapshotPath]);
  });

  it('prunes each generation of a chain of snapshots in turn', async () => {
    const world = createWorld();
    await writeHistory(world);
    const first = await world.replicaA.compact();
    await world.timers.advance(3 * DAY_MS);
    await world.replicaA.edit((document) => document.add('a-six'));
    const second = await world.replicaA.compact();
    if (first.status !== 'compacted' || second.status !== 'compacted') {
      throw new Error('expected two compactions');
    }
    const expected = await loadSetDocument(world.fileSystem, DIRECTORY);

    await world.timers.advance(4 * DAY_MS);
    expect((await world.replicaA.prune()).sort()).toEqual([...first.supersededPaths].sort());
    expect((await loadSetDocument(world.fileSystem, DIRECTORY)).equals(expected)).toBe(true);

    await world.timers.advance(3 * DAY_MS);
    expect((await world.replicaA.prune()).sort()).toEqual([...second.supersededPaths].sort());
    expect((await loadSetDocument(world.fileSystem, DIRECTORY)).equals(expected)).toBe(true);
    expect(
      (await listPaths(world.fileSystem)).filter((path) => replicaOf(path) === REPLICA_A),
    ).toEqual([second.snapshotPath]);
  });
});

describe('crashes during compaction', () => {
  const MUTATING_METHODS = new Set([
    'append',
    'writeAtomic',
    'remove',
    'recordSegmentCreated',
    'markSegmentClosed',
    'markSegmentsSuperseded',
    'forgetSegments',
  ]);

  /**
   * Runs a compaction in which the process dies at the `crashAt`-th mutating call to the file
   * system or the journal: that call fails (optionally after writing half its bytes) and so does
   * every call after it. Returns whether the crash point was reached.
   */
  async function compactWithCrash(
    world: World,
    crashAt: number,
    shouldWritePartially: boolean,
  ): Promise<{ hasCrashed: boolean; document: GrowOnlySetDocument }> {
    let mutationCount = 0;
    let hasCrashed = false;
    const interceptor = async (
      methodName: string,
      parameters: readonly unknown[],
    ): Promise<void> => {
      if (hasCrashed) {
        throw new Error('the process is dead');
      }
      if (!MUTATING_METHODS.has(methodName)) {
        return;
      }
      if (mutationCount === crashAt) {
        hasCrashed = true;
        if (methodName === 'append' && shouldWritePartially) {
          const [path, bytes] = parameters as [string, Uint8Array];
          await world.fileSystem.append(path, bytes.subarray(0, Math.floor(bytes.length / 2)));
        }
        throw new Error('crash');
      }
      mutationCount += 1;
    };
    const { document, log } = await world.replicaA.open(
      interceptCalls<NotebookFileSystem>(world.fileSystem, interceptor),
      interceptCalls<ReplicaJournal>(world.replicaA.journal, interceptor),
    );
    document.add('typed just before compaction');
    await log.compact(document).catch(() => undefined);
    log.destroy();
    return { hasCrashed, document };
  }

  it.each([false, true])(
    'loses nothing and recovers, whichever step the process dies at (partial writes: %s)',
    async (shouldWritePartially) => {
      let crashPointCount = 0;
      for (let crashAt = 0; ; crashAt += 1) {
        const world = createWorld();
        await writeHistory(world);
        const before = await loadSetDocument(world.fileSystem, DIRECTORY);
        const { hasCrashed } = await compactWithCrash(world, crashAt, shouldWritePartially);
        if (!hasCrashed) {
          break;
        }
        crashPointCount += 1;
        const context = `crash at mutation ${crashAt}`;

        // Straight after the crash: everything that was durable before is still readable.
        const afterCrash = await loadSetDocument(world.fileSystem, DIRECTORY);
        for (const value of before.values()) {
          expect(afterCrash.values(), context).toContain(value);
        }
        expect(afterCrash.hasPendingUpdates, context).toBe(false);

        // The next session works normally: it can edit, compact and, later, prune.
        await world.replicaA.edit((document) => document.add('after the crash'));
        const expected = await loadSetDocument(world.fileSystem, DIRECTORY);
        const recompaction = await world.replicaA.compact();
        expect(recompaction.status, context).toBe('compacted');
        expect((await loadSetDocument(world.fileSystem, DIRECTORY)).equals(expected), context).toBe(
          true,
        );

        await world.timers.advance(8 * DAY_MS);
        await world.replicaA.prune();
        const afterPrune = await loadSetDocument(world.fileSystem, DIRECTORY);
        expect(afterPrune.equals(expected), context).toBe(true);
        expect(afterPrune.values(), context).toContain('after the crash');

        // Pruning left one sealed file of this replica, the final snapshot, and at most the one
        // file the dead session never sealed (its segment, or the snapshot it was writing):
        // without `SEAL` a file cannot be told from a shorter copy of a longer one, so it is
        // never compacted away.
        const ownPaths = (await listPaths(world.fileSystem)).filter(
          (path) => replicaOf(path) === REPLICA_A,
        );
        const sealedKinds: (string | undefined)[] = [];
        let unsealedCount = 0;
        for (const path of ownPaths) {
          if ((await decodeFile(world.fileSystem, path)).state.isSealed) {
            sealedKinds.push(kindOf(path));
          } else {
            unsealedCount += 1;
          }
        }
        expect(sealedKinds, context).toEqual(['snapshot']);
        expect(unsealedCount, context).toBeLessThanOrEqual(1);
        const scanner = new SupersessionScanner(world.fileSystem);
        expect(await scanner.findSupersededPaths(await world.fileSystem.list('')), context).toEqual(
          new Set(),
        );
      }
      // flush, seal, close, journal snapshot, write snapshot, close snapshot, mark superseded
      expect(crashPointCount).toBeGreaterThanOrEqual(7);
    },
  );

  it('marks segments superseded when the crash came between the snapshot and the journal', async () => {
    const world = createWorld();
    await writeHistory(world);
    const failingJournal = interceptCalls<ReplicaJournal>(world.replicaA.journal, (methodName) => {
      if (methodName === 'markSegmentsSuperseded') {
        throw new Error('crash');
      }
    });
    const crashed = await world.replicaA.open(world.fileSystem, failingJournal);
    await expect(crashed.log.compact(crashed.document)).rejects.toBeInstanceOf(
      NotebookStorageError,
    );
    crashed.log.destroy();
    const snapshotPath = (await listPaths(world.fileSystem)).find(
      (path) => kindOf(path) === 'snapshot',
    );
    expect(
      (await world.replicaA.journal.listSegments(DIRECTORY)).every(
        (entry) => entry.supersededAtMs === null,
      ),
    ).toBe(true);

    // The grace period starts when the journal learns of the supersession, not before.
    await world.timers.advance(30 * DAY_MS);
    expect(await world.replicaA.prune()).toEqual([]);
    const marked = (await world.replicaA.journal.listSegments(DIRECTORY)).filter(
      (entry) => entry.supersededAtMs !== null,
    );
    expect(marked).toHaveLength(3);
    expect(marked.every((entry) => entry.supersededAtMs === world.timers.now())).toBe(true);
    await world.timers.advance(7 * DAY_MS);
    expect(await world.replicaA.prune()).toHaveLength(3);
    expect(
      (await listPaths(world.fileSystem)).filter((path) => replicaOf(path) === REPLICA_A),
    ).toEqual([snapshotPath]);
  });
});

describe('a rolled-back clone of a replica', () => {
  it('creates a segment with the same number without disturbing the original', async () => {
    const world = createWorld();
    await writeHistory(world);
    // A browser profile is cloned (or restored from a backup): same replica id, same journal,
    // same files, and from here on two independent histories.
    const cloneFileSystem = world.fileSystem.clone();
    const clone = new Replica(
      'clone',
      cloneFileSystem,
      world.timers,
      world.replicaA.journal.clone(),
    );

    await world.replicaA.edit((document) => document.add('written by the original'));
    await clone.edit((document) => document.add('written by the clone'));

    const originalNew = (await listPaths(world.fileSystem)).filter(
      (path) => parseSegmentFileName(fileNameOfPath(path))?.segmentNumber === 4,
    );
    const cloneNew = (await listPaths(cloneFileSystem)).filter(
      (path) => parseSegmentFileName(fileNameOfPath(path))?.segmentNumber === 4,
    );
    expect(originalNew).toHaveLength(1);
    expect(cloneNew).toHaveLength(1);
    expect(replicaOf(originalNew[0] ?? '')).toBe(REPLICA_A);
    expect(replicaOf(cloneNew[0] ?? '')).toBe(REPLICA_A);
    expect(originalNew[0]).not.toBe(cloneNew[0]);

    // Both compact: each supersedes only what its own journal lists.
    const originalCompaction = await world.replicaA.compact();
    const cloneCompaction = await clone.compact();
    if (originalCompaction.status !== 'compacted' || cloneCompaction.status !== 'compacted') {
      throw new Error('expected both to compact');
    }
    expect(originalCompaction.supersededPaths).not.toContain(cloneNew[0]);
    expect(cloneCompaction.supersededPaths).not.toContain(originalNew[0]);

    // The two folders are merged file by file, as any sync would: no path holds different bytes.
    const merged = new MemoryFileSystem();
    for (const source of [world.fileSystem, cloneFileSystem]) {
      for (const entry of await source.list('')) {
        const bytes = (await source.read(entry.path)) as Uint8Array;
        const existing = await merged.read(entry.path);
        if (existing === null) {
          await merged.append(entry.path, bytes);
        } else {
          expect(existing, entry.path).toEqual(bytes);
        }
      }
    }
    const document = await loadSetDocument(merged, DIRECTORY);
    expect(document.hasPendingUpdates).toBe(false);
    expect(document.values().sort()).toEqual(
      [...HISTORY_VALUES, 'written by the original', 'written by the clone'].sort(),
    );

    // Pruning on either side, after the merge, still loses nothing.
    await world.timers.advance(8 * DAY_MS);
    const mergedOriginal = new Replica('a', merged, world.timers, world.replicaA.journal);
    await mergedOriginal.prune();
    const mergedClone = new Replica('clone', merged, world.timers, clone.journal);
    await mergedClone.prune();
    const afterPrune = await loadSetDocument(merged, DIRECTORY);
    expect(afterPrune.equals(document)).toBe(true);
  });
});

describe('a replica restored from a copy taken in the middle of a session', () => {
  /** Copies what `source` has more of, file by file, as any sync would. */
  async function copyMissingTails(source: MemoryFileSystem, target: MemoryFileSystem) {
    for (const entry of await source.list('')) {
      const held = (await target.read(entry.path))?.length ?? 0;
      if (entry.size > held) {
        const tail = (await source.read(entry.path, { offset: held })) as Uint8Array;
        await target.append(entry.path, tail, { expectedSize: held });
      }
    }
  }

  it.each([
    ['the session was killed later', false],
    ['the session closed cleanly later', true],
  ])(
    'does not supersede a segment of which a longer copy exists elsewhere (%s)',
    async (_name, closesCleanly) => {
      const world = createWorld();
      await writeHistory(world);
      const session = await world.replicaA.open();
      session.document.add('written before the backup');
      await session.log.flush();
      // The folder and the profile are copied while the session's segment is still open…
      const backupFileSystem = world.fileSystem.clone();
      const backupJournal = world.replicaA.journal.clone();
      // …the session writes more into that same segment, and a sync carries it elsewhere.
      session.document.add('written after the backup');
      await session.log.flush();
      if (closesCleanly) {
        await session.log.close();
      }
      const elsewhere = world.fileSystem.clone();

      // The device is restored from the copy: it holds a shorter prefix of that segment, and
      // its journal, seeing no live session, counts the segment as closed.
      const restored = new Replica('restored', backupFileSystem, world.timers, backupJournal);
      const result = await restored.compact();
      const openSegmentPath = (await backupJournal.listSegments(DIRECTORY)).at(-2)?.path;
      if (result.status === 'compacted') {
        expect(result.supersededPaths).not.toContain(openSegmentPath);
      }

      // Whatever it wrote reaches the store that has the longer copy. Nothing may be hidden.
      await copyMissingTails(backupFileSystem, elsewhere);
      const document = await loadSetDocument(elsewhere, DIRECTORY);
      expect(document.values()).toContain('written before the backup');
      expect(document.values()).toContain('written after the backup');

      // And the other way round: the restored device gets the tail back and keeps reading it.
      await copyMissingTails(elsewhere, backupFileSystem);
      const recovered = await loadSetDocument(backupFileSystem, DIRECTORY);
      expect(recovered.equals(document)).toBe(true);
    },
  );

  it('still compacts the sealed segments around the one it cannot vouch for', async () => {
    const world = createWorld();
    await writeHistory(world);
    const session = await world.replicaA.open();
    session.document.add('in a segment that is never sealed');
    await session.log.flush();
    session.log.destroy();

    const result = await world.replicaA.compact();
    if (result.status !== 'compacted') {
      throw new Error('expected a compaction');
    }
    // Three sealed segments of the history; the killed session's segment stays as it is.
    expect(result.supersededPaths).toHaveLength(3);
    const document = await loadSetDocument(world.fileSystem, DIRECTORY);
    expect(document.values().sort()).toEqual(
      [...HISTORY_VALUES, 'in a segment that is never sealed'].sort(),
    );
  });

  it('does not count unsealed segments towards compaction being due', async () => {
    const world = createWorld({ compactionSegmentThreshold: 2 });
    for (let session = 0; session < 4; session += 1) {
      const { document, log } = await world.replicaA.open();
      document.add(`killed session ${session}`);
      await log.flush();
      log.destroy();
    }
    const opened = await world.replicaA.open();
    expect(await opened.log.isCompactionDue()).toBe(false);
    expect(await opened.log.compact(opened.document)).toEqual({
      status: 'skipped',
      reason: 'nothing-to-compact',
    });
    await opened.log.close();
  });
});

describe('random histories', () => {
  interface Simulation {
    readonly random: SeededRandom;
    readonly fileSystem: MemoryFileSystem;
    readonly timers: ManualTimers;
    readonly replicas: Replica[];
    /** Receives every update at the moment it becomes durable: the truth to compare against. */
    readonly oracle: GrowOnlySetDocument;
    readonly counts: { compactions: number; prunedFiles: number };
  }

  async function runSession(simulation: Simulation, replica: Replica): Promise<void> {
    const { random, oracle } = simulation;
    const { document, log } = await replica.open();
    const produced: Uint8Array[] = [];
    document.onLocalUpdate((update) => produced.push(update));
    const makeEdits = (): void => {
      for (let edit = random.integer(5); edit > 0; edit -= 1) {
        const live = document.liveEntries();
        if (live.length > 0 && random.chance(0.3)) {
          const victim = random.pick(live);
          document.remove(victim.author, victim.sequence);
        } else {
          document.add(`${document.author}:${random.integer(1_000_000)}`);
        }
      }
    };

    makeEdits();
    if (random.chance(0.5)) {
      await log.flush();
      makeEdits();
    }
    if (random.chance(0.4)) {
      const result = await log.compact(document);
      simulation.counts.compactions += result.status === 'compacted' ? 1 : 0;
      makeEdits();
    }
    if (random.chance(0.3)) {
      simulation.counts.prunedFiles += (await log.pruneSuperseded()).length;
    }
    if (random.chance(0.8)) {
      await log.close();
    } else {
      // The tab is killed: what was flushed survives, the session's segment stays unsealed,
      // and sometimes the last write was cut short.
      await log.flush();
      log.destroy();
      const openSegment = (await replica.journal.listSegments(DIRECTORY)).find(
        (entry) => !entry.isClosed,
      );
      if (openSegment !== undefined && random.chance(0.5)) {
        const torn = encodeUpdateRecord(random.bytes(20)).subarray(0, 1 + random.integer(20));
        await simulation.fileSystem.append(openSegment.path, torn);
      }
    }
    oracle.applyUpdateBatches([produced]);
  }

  it.each([1, 2, 3, 4, 5, 6, 7, 8])(
    'compaction and pruning never change the document (seed %i)',
    async (seed) => {
      const random = createSeededRandom(seed);
      const fileSystem = new MemoryFileSystem();
      const timers = new ManualTimers();
      const options: DocumentLogOptions = {
        segmentTargetBytes: 200,
        supersededGraceMs: 10_000,
      };
      const simulation: Simulation = {
        random,
        fileSystem,
        timers,
        oracle: new GrowOnlySetDocument('oracle'),
        counts: { compactions: 0, prunedFiles: 0 },
        replicas: ['r1', 'r2', 'r3'].map(
          (name) => new Replica(name, fileSystem, timers, new MemoryReplicaJournal(), options),
        ),
      };

      // A page left open on another device for the whole run, following along with readNew.
      const observerLog = new DocumentLog(fileSystem, new MemoryReplicaJournal(), DIRECTORY);
      const observer = new GrowOnlySetDocument('observer');
      observer.applyUpdateBatches(await observerLog.readAll());

      for (let step = 0; step < 60; step += 1) {
        await runSession(simulation, random.pick(simulation.replicas));
        await timers.advance(random.integer(6_000));

        const loaded = await loadSetDocument(fileSystem, DIRECTORY);
        expect(loaded.hasPendingUpdates, `seed ${seed} step ${step}`).toBe(false);
        expect(loaded.equals(simulation.oracle), `seed ${seed} step ${step}`).toBe(true);
        expect(loaded.values(), `seed ${seed} step ${step}`).toEqual(simulation.oracle.values());

        observer.applyUpdateBatches(await observerLog.readNew());
        expect(observer.equals(simulation.oracle), `seed ${seed} step ${step} (observer)`).toBe(
          true,
        );
        expect(
          observerLog.segmentProblems.every((report) => report.problem.kind === 'torn-tail'),
          `seed ${seed} step ${step} (problems)`,
        ).toBe(true);

        // Any store may already have deleted any of what a complete snapshot supersedes.
        const mixed = fileSystem.clone();
        const scanner = new SupersessionScanner(mixed);
        for (const path of await scanner.findSupersededPaths(await mixed.list(''))) {
          if (random.chance(0.5)) {
            await mixed.remove(path);
          }
        }
        const fromMix = await loadSetDocument(mixed, DIRECTORY);
        expect(fromMix.equals(simulation.oracle), `seed ${seed} step ${step} (mixed)`).toBe(true);
      }

      // The run exercised what it is meant to: several compactions, and files really deleted.
      expect(simulation.counts.compactions).toBeGreaterThan(3);
      expect(simulation.counts.prunedFiles).toBeGreaterThan(3);
    },
  );
});
