import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { NotebookStorageError } from '../file-system/notebook-file-system';
import type { SessionLockManager } from './indexed-db-replica-journal';
import { IndexedDbReplicaJournal } from './indexed-db-replica-journal';
import type { JournalSegment } from './replica-journal';
import { describeReplicaJournalContract } from './replica-journal-contract';

/** Web Locks as far as the journal uses them: exclusive named locks held while a callback runs. */
class MemoryLockManager implements SessionLockManager {
  private readonly heldNames = new Set<string>();

  async request(name: string, callback: () => Promise<unknown>): Promise<unknown> {
    this.heldNames.add(name);
    try {
      return await callback();
    } finally {
      this.heldNames.delete(name);
    }
  }

  async query(): Promise<{ held: { name: string }[] }> {
    return { held: [...this.heldNames].map((name) => ({ name })) };
  }
}

const openSegment = (path: string): JournalSegment => ({
  path,
  createdAtMs: 1,
  isClosed: false,
  supersededAtMs: null,
});

const isClosedByPath = async (
  journal: IndexedDbReplicaJournal,
  directory: string,
): Promise<Record<string, boolean>> =>
  Object.fromEntries(
    (await journal.listSegments(directory)).map((segment) => [segment.path, segment.isClosed]),
  );

describeReplicaJournalContract('IndexedDbReplicaJournal', async () => {
  const journal = new IndexedDbReplicaJournal({
    databaseName: 'journal-under-test',
    indexedDb: new IDBFactory(),
    locks: new MemoryLockManager(),
  });
  return { journal, dispose: () => journal.close() };
});

describeReplicaJournalContract('IndexedDbReplicaJournal without Web Locks', async () => {
  const journal = new IndexedDbReplicaJournal({
    databaseName: 'journal-under-test',
    indexedDb: new IDBFactory(),
    locks: null,
  });
  return { journal, dispose: () => journal.close() };
});

type IsAssignable<Source, Target> = Source extends Target ? true : false;
/** Fails to compile if `navigator.locks` could not be passed to the journal. */
const acceptsPlatformLocks: IsAssignable<LockManager, SessionLockManager> = true;

describe('IndexedDbReplicaJournal', () => {
  it('accepts the platform’s LockManager (checked by the compiler)', () => {
    expect(acceptsPlatformLocks).toBe(true);
  });

  it('keeps the replica id and segments across sessions', async () => {
    const indexedDb = new IDBFactory();
    const locks = new MemoryLockManager();
    const first = new IndexedDbReplicaJournal({ databaseName: 'journal', indexedDb, locks });
    const replicaId = await first.getReplicaId();
    await first.recordSegmentCreated(openSegment('index/a.ilog'));
    await first.close();

    const second = new IndexedDbReplicaJournal({ databaseName: 'journal', indexedDb, locks });
    expect(await second.getReplicaId()).toBe(replicaId);
    expect(await second.listSegments('index')).toEqual([openSegment('index/a.ilog')]);
    await second.close();
  });

  it('gives two tabs racing on a fresh profile the same replica id', async () => {
    const indexedDb = new IDBFactory();
    const first = new IndexedDbReplicaJournal({ databaseName: 'journal', indexedDb, locks: null });
    const second = new IndexedDbReplicaJournal({ databaseName: 'journal', indexedDb, locks: null });
    const [firstId, secondId] = await Promise.all([first.getReplicaId(), second.getReplicaId()]);
    expect(firstId).toBe(secondId);
    await Promise.all([first.close(), second.close()]);
  });

  it('keeps journals of different notebooks apart', async () => {
    const indexedDb = new IDBFactory();
    const first = new IndexedDbReplicaJournal({ databaseName: 'one', indexedDb, locks: null });
    const second = new IndexedDbReplicaJournal({ databaseName: 'two', indexedDb, locks: null });
    await first.recordSegmentCreated(openSegment('index/a.ilog'));
    expect(await second.listSegments('index')).toEqual([]);
    expect(await second.getReplicaId()).not.toBe(await first.getReplicaId());
    await Promise.all([first.close(), second.close()]);
  });

  it('closes the open segments of sessions that have ended', async () => {
    const indexedDb = new IDBFactory();
    const locks = new MemoryLockManager();
    const crashed = new IndexedDbReplicaJournal({ databaseName: 'journal', indexedDb, locks });
    await crashed.recordSegmentCreated(openSegment('index/a.ilog'));
    await crashed.recordSegmentCreated(openSegment('pages/abc/b.ilog'));
    await crashed.close();

    const next = new IndexedDbReplicaJournal({ databaseName: 'journal', indexedDb, locks });
    await next.closeOpenSegments();
    expect(await isClosedByPath(next, 'index')).toEqual({ 'index/a.ilog': true });
    expect(await isClosedByPath(next, 'pages/abc')).toEqual({ 'pages/abc/b.ilog': true });
    await next.close();
  });

  it('leaves the open segments of a session in another live tab alone', async () => {
    const indexedDb = new IDBFactory();
    const locks = new MemoryLockManager();
    const firstTab = new IndexedDbReplicaJournal({ databaseName: 'journal', indexedDb, locks });
    await firstTab.recordSegmentCreated(openSegment('index/first.ilog'));

    const secondTab = new IndexedDbReplicaJournal({ databaseName: 'journal', indexedDb, locks });
    await secondTab.closeOpenSegments();
    await secondTab.recordSegmentCreated(openSegment('index/second.ilog'));
    expect(await isClosedByPath(secondTab, 'index')).toEqual({
      'index/first.ilog': false,
      'index/second.ilog': false,
    });

    // The first tab goes away; the next notebook open closes what it left behind, and only that.
    await firstTab.close();
    await secondTab.closeOpenSegments();
    expect(await isClosedByPath(secondTab, 'index')).toEqual({
      'index/first.ilog': true,
      'index/second.ilog': false,
    });
    await secondTab.close();
  });

  it('closes every other session’s open segments when Web Locks are unavailable', async () => {
    const indexedDb = new IDBFactory();
    const firstTab = new IndexedDbReplicaJournal({
      databaseName: 'journal',
      indexedDb,
      locks: null,
    });
    await firstTab.recordSegmentCreated(openSegment('index/first.ilog'));
    const secondTab = new IndexedDbReplicaJournal({
      databaseName: 'journal',
      indexedDb,
      locks: null,
    });
    await secondTab.closeOpenSegments();
    expect(await isClosedByPath(secondTab, 'index')).toEqual({ 'index/first.ilog': true });
    await Promise.all([firstTab.close(), secondTab.close()]);
  });

  it('reports storage failures as NotebookStorageError', async () => {
    const journal = new IndexedDbReplicaJournal({
      databaseName: 'journal',
      indexedDb: new IDBFactory(),
      locks: null,
    });
    await journal.getReplicaId();
    await journal.close();
    await expect(journal.listSegments('index')).rejects.toBeInstanceOf(NotebookStorageError);
    await expect(journal.getReplicaId()).rejects.toMatchObject({ reason: 'unavailable' });
  });
});
