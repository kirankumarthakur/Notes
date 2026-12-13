import type { ReplicaId } from '@inkleaf/core';
import { createRandomToken, createReplicaId, isIdString } from '@inkleaf/core';
import { NotebookStorageError } from '../file-system/notebook-file-system';
import { withStorageErrors } from '../file-system/storage-error-mapping';
import {
  awaitRequest,
  awaitTransaction,
  defaultIndexedDb,
  openIndexedDb,
} from '../indexed-db-requests';
import { directoryOfPath } from '../layout';
import type { JournalSegment, ReplicaJournal } from './replica-journal';

const DATABASE_VERSION = 1;
const META_STORE = 'meta';
const SEGMENTS_STORE = 'segments';
const DIRECTORY_INDEX = 'directory';
const REPLICA_ID_KEY = 'replicaId';
const NEXT_SEQUENCE_KEY = 'nextSequence';
const SESSION_ID_LENGTH = 16;

/**
 * The subset of the Web Locks API the journal uses to tell a live session from a dead one. A
 * browser's `navigator.locks` satisfies it.
 */
export interface SessionLockManager {
  request(name: string, callback: () => Promise<unknown>): Promise<unknown>;
  query(): Promise<{ readonly held?: readonly { readonly name?: string }[] }>;
}

export interface IndexedDbReplicaJournalOptions {
  /** One database per notebook, separate from the notebook's own files. */
  readonly databaseName: string;
  /** Defaults to the global `indexedDB`. */
  readonly indexedDb?: IDBFactory;
  /**
   * Defaults to `navigator.locks` where it exists. Pass `null` to do without; then
   * `closeOpenSegments` cannot tell another tab's live session from a dead one and closes both.
   */
  readonly locks?: SessionLockManager | null;
}

interface StoredSegment {
  readonly path: string;
  readonly directory: string;
  readonly createdAtMs: number;
  readonly isClosed: boolean;
  readonly supersededAtMs: number | null;
  /** Orders segments by creation even when clocks repeat or run backwards. */
  readonly sequence: number;
  /** The journal instance that created the segment: one tab's session. */
  readonly sessionId: string;
}

/**
 * The replica journal of a browser profile, in IndexedDB outside the notebook's own storage.
 *
 * Two tabs of one profile share a journal and are distinct sessions. Each instance holds a Web
 * Lock named after its session for as long as it is open; the browser releases it when the tab
 * dies. `closeOpenSegments` closes only segments whose session no longer holds its lock, so
 * opening a notebook in a second tab never makes the first tab's active segments compactable
 * while it is still appending to them.
 */
export class IndexedDbReplicaJournal implements ReplicaJournal {
  private readonly databaseName: string;
  private readonly indexedDb: IDBFactory | undefined;
  private readonly locks: SessionLockManager | null;
  private readonly sessionId = createRandomToken(SESSION_ID_LENGTH);
  private database: Promise<IDBDatabase> | null = null;
  private sessionLockHeld: Promise<void> | null = null;
  private releaseSessionLock: () => void = () => undefined;
  private isClosed = false;

  constructor(options: IndexedDbReplicaJournalOptions) {
    this.databaseName = options.databaseName;
    this.indexedDb = options.indexedDb;
    this.locks = options.locks === undefined ? defaultLockManager() : options.locks;
  }

  async getReplicaId(): Promise<ReplicaId> {
    return this.withTransaction('read the replica id', 'readwrite', async (transaction) => {
      const meta = transaction.objectStore(META_STORE);
      const stored: unknown = await awaitRequest(meta.get(REPLICA_ID_KEY));
      if (isIdString(stored)) {
        return stored as ReplicaId;
      }
      const replicaId = createReplicaId();
      meta.put(replicaId, REPLICA_ID_KEY);
      return replicaId;
    });
  }

  async recordSegmentCreated(entry: JournalSegment): Promise<void> {
    // Hold the session lock before the entry exists, so no other tab can see an open segment of
    // this session without also seeing that the session is alive.
    await this.holdSessionLock();
    await this.withTransaction(`journal ${entry.path}`, 'readwrite', async (transaction) => {
      const meta = transaction.objectStore(META_STORE);
      const segments = transaction.objectStore(SEGMENTS_STORE);
      const existing = (await awaitRequest(segments.get(entry.path))) as StoredSegment | undefined;
      const storedSequence: unknown = await awaitRequest(meta.get(NEXT_SEQUENCE_KEY));
      const nextSequence = typeof storedSequence === 'number' ? storedSequence : 0;
      segments.put({
        path: entry.path,
        directory: directoryOfPath(entry.path),
        createdAtMs: entry.createdAtMs,
        isClosed: entry.isClosed,
        supersededAtMs: entry.supersededAtMs,
        sequence: existing?.sequence ?? nextSequence,
        sessionId: this.sessionId,
      } satisfies StoredSegment);
      meta.put(nextSequence + 1, NEXT_SEQUENCE_KEY);
    });
  }

  async markSegmentClosed(path: string): Promise<void> {
    await this.updateSegments('close a journalled segment', [path], (segment) => ({
      ...segment,
      isClosed: true,
    }));
  }

  async markSegmentsSuperseded(paths: readonly string[], supersededAtMs: number): Promise<void> {
    await this.updateSegments('mark journalled segments superseded', paths, (segment) => ({
      ...segment,
      supersededAtMs,
    }));
  }

  async forgetSegments(paths: readonly string[]): Promise<void> {
    await this.withTransaction('forget journalled segments', 'readwrite', async (transaction) => {
      const segments = transaction.objectStore(SEGMENTS_STORE);
      for (const path of paths) {
        segments.delete(path);
      }
    });
  }

  async listSegments(directory: string): Promise<JournalSegment[]> {
    return this.withTransaction('list journalled segments', 'readonly', async (transaction) => {
      const index = transaction.objectStore(SEGMENTS_STORE).index(DIRECTORY_INDEX);
      const stored = (await awaitRequest(index.getAll(directory))) as StoredSegment[];
      return stored
        .sort((left, right) => left.sequence - right.sequence)
        .map((segment) => ({
          path: segment.path,
          createdAtMs: segment.createdAtMs,
          isClosed: segment.isClosed,
          supersededAtMs: segment.supersededAtMs,
        }));
    });
  }

  async closeOpenSegments(): Promise<void> {
    const liveSessionIds = await this.liveSessionIds();
    await this.withTransaction('close journalled segments', 'readwrite', async (transaction) => {
      const segments = transaction.objectStore(SEGMENTS_STORE);
      const stored = (await awaitRequest(segments.getAll())) as StoredSegment[];
      for (const segment of stored) {
        if (!segment.isClosed && !liveSessionIds.has(segment.sessionId)) {
          segments.put({ ...segment, isClosed: true } satisfies StoredSegment);
        }
      }
    });
  }

  /**
   * Ends this session: releases its lock, so its open segments count as closed for the next
   * `closeOpenSegments`, and closes the database connection.
   */
  async close(): Promise<void> {
    this.isClosed = true;
    this.releaseSessionLock();
    const database = await this.database?.catch(() => null);
    database?.close();
    this.database = null;
  }

  private lockName(sessionId: string): string {
    return `inkleaf-journal-session:${this.databaseName}:${sessionId}`;
  }

  private holdSessionLock(): Promise<void> {
    const locks = this.locks;
    if (locks === null) {
      return Promise.resolve();
    }
    this.sessionLockHeld ??= new Promise<void>((resolveHeld, rejectHeld) => {
      const untilClosed = new Promise<void>((resolveReleased) => {
        this.releaseSessionLock = resolveReleased;
      });
      locks
        .request(this.lockName(this.sessionId), () => {
          resolveHeld();
          return untilClosed;
        })
        .catch(rejectHeld);
    });
    return this.sessionLockHeld;
  }

  /** Sessions of this journal that are alive: those holding their lock. */
  private async liveSessionIds(): Promise<Set<string>> {
    const liveSessionIds = new Set<string>();
    if (this.locks === null) {
      return liveSessionIds;
    }
    const prefix = this.lockName('');
    const snapshot = await this.locks.query();
    for (const lock of snapshot.held ?? []) {
      if (lock.name?.startsWith(prefix) === true) {
        liveSessionIds.add(lock.name.slice(prefix.length));
      }
    }
    return liveSessionIds;
  }

  private async updateSegments(
    action: string,
    paths: readonly string[],
    update: (segment: StoredSegment) => StoredSegment,
  ): Promise<void> {
    await this.withTransaction(action, 'readwrite', async (transaction) => {
      const segments = transaction.objectStore(SEGMENTS_STORE);
      for (const path of paths) {
        const segment = (await awaitRequest(segments.get(path))) as StoredSegment | undefined;
        if (segment !== undefined) {
          segments.put(update(segment));
        }
      }
    });
  }

  private withTransaction<Result>(
    action: string,
    mode: IDBTransactionMode,
    operation: (transaction: IDBTransaction) => Promise<Result>,
  ): Promise<Result> {
    return withStorageErrors(action, async () => {
      const database = await this.openDatabase();
      let transaction: IDBTransaction;
      try {
        transaction = database.transaction([META_STORE, SEGMENTS_STORE], mode);
      } catch (error) {
        // The connection was closed underneath us; reopen on the next call.
        this.database = null;
        throw error;
      }
      const committed = awaitTransaction(transaction);
      committed.catch(() => undefined);
      const result = await operation(transaction);
      await committed;
      return result;
    });
  }

  private async openDatabase(): Promise<IDBDatabase> {
    if (this.isClosed) {
      throw new NotebookStorageError('unavailable', `${this.databaseName} has been closed`);
    }
    this.database ??= openIndexedDb(
      this.indexedDb ?? defaultIndexedDb(),
      this.databaseName,
      DATABASE_VERSION,
      (database) => {
        database.createObjectStore(META_STORE);
        const segments = database.createObjectStore(SEGMENTS_STORE, { keyPath: 'path' });
        segments.createIndex(DIRECTORY_INDEX, 'directory');
      },
    );
    try {
      return await this.database;
    } catch (error) {
      this.database = null;
      throw error;
    }
  }
}

function defaultLockManager(): SessionLockManager | null {
  const navigatorLike = (globalThis as { navigator?: { locks?: SessionLockManager } }).navigator;
  return navigatorLike?.locks ?? null;
}
