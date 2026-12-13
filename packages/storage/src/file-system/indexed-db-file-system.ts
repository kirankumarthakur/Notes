import {
  awaitRequest,
  awaitTransaction,
  defaultIndexedDb,
  openIndexedDb,
} from '../indexed-db-requests';
import {
  assertValidExpectedSize,
  assertValidRange,
  isHiddenPath,
  resolveRange,
} from './file-system-paths';
import type {
  AppendOptions,
  ByteRange,
  FileEntry,
  NotebookFileSystem,
} from './notebook-file-system';
import {
  assertValidPath,
  assertValidPrefix,
  NotebookStorageError,
  SizeMismatchError,
} from './notebook-file-system';
import { PathQueue } from './path-queue';
import { withStorageErrors } from './storage-error-mapping';

const DATABASE_VERSION = 1;
const FILES_STORE = 'files';
const CHUNKS_STORE = 'chunks';
/** Sorts after every character a path can contain, so it bounds a prefix range. */
const HIGHEST_KEY_CHARACTER = '￿';
/**
 * Large writes are split so that a ranged read of a big file (sync reads 1 MiB at a time) loads
 * only the chunks it spans rather than one multi-megabyte value.
 */
const MAX_CHUNK_BYTES = 256 * 1024;

interface FileRecord {
  readonly path: string;
  readonly size: number;
}

export interface IndexedDbFileSystemOptions {
  /** One database per notebook. */
  readonly databaseName: string;
  /** Defaults to the global `indexedDB`. */
  readonly indexedDb?: IDBFactory;
}

/**
 * A notebook in IndexedDB: the default in browsers, and the only option on iPadOS.
 *
 * `files` maps a path to its size. `chunks` maps `[path, offset]` to the bytes that start at
 * that offset. An append adds chunks and updates the size in one readwrite transaction, so it
 * costs O(appended bytes) and is atomic; keying chunks by their offset lets a ranged read seek
 * straight to the chunks it spans.
 */
export class IndexedDbFileSystem implements NotebookFileSystem {
  private readonly queue = new PathQueue();
  private readonly databaseName: string;
  private readonly indexedDb: IDBFactory | undefined;
  private database: Promise<IDBDatabase> | null = null;
  private isClosed = false;

  constructor(options: IndexedDbFileSystemOptions) {
    this.databaseName = options.databaseName;
    this.indexedDb = options.indexedDb;
  }

  async list(prefix: string): Promise<FileEntry[]> {
    assertValidPrefix(prefix);
    return withStorageErrors(`list ${prefix}`, async () => {
      const transaction = await this.transaction([FILES_STORE], 'readonly');
      const range = IDBKeyRange.bound(prefix, prefix + HIGHEST_KEY_CHARACTER);
      const records = (await awaitRequest(
        transaction.objectStore(FILES_STORE).getAll(range),
      )) as FileRecord[];
      return records
        .filter((record) => !isHiddenPath(record.path))
        .map((record) => ({ path: record.path, size: record.size }));
    });
  }

  async read(path: string, range?: ByteRange): Promise<Uint8Array | null> {
    assertValidPath(path);
    assertValidRange(range);
    return this.run(path, `read ${path}`, async () => {
      const transaction = await this.transaction([FILES_STORE, CHUNKS_STORE], 'readonly');
      const record = await getFileRecord(transaction, path);
      if (record === undefined) {
        return null;
      }
      const { start, end } = resolveRange(range, record.size);
      const bytes = new Uint8Array(end - start);
      if (end === start) {
        return bytes;
      }
      const chunks = transaction.objectStore(CHUNKS_STORE);
      // The chunk containing `start` is the last one that begins at or before it.
      const firstChunkCursor = await awaitRequest(
        chunks.openKeyCursor(IDBKeyRange.bound([path, 0], [path, start]), 'prev'),
      );
      const firstChunkOffset = chunkOffsetOfKey(firstChunkCursor?.key) ?? start;
      const spannedRange = IDBKeyRange.bound([path, firstChunkOffset], [path, end], false, true);
      const [keys, values] = await Promise.all([
        awaitRequest(chunks.getAllKeys(spannedRange)),
        awaitRequest(chunks.getAll(spannedRange)) as Promise<Uint8Array[]>,
      ]);
      keys.forEach((key, index) => {
        const chunkOffset = chunkOffsetOfKey(key);
        const chunk = values[index];
        if (chunkOffset === null || chunk === undefined) {
          return;
        }
        const from = Math.max(start, chunkOffset);
        const to = Math.min(end, chunkOffset + chunk.length);
        if (to > from) {
          bytes.set(chunk.subarray(from - chunkOffset, to - chunkOffset), from - start);
        }
      });
      return bytes;
    });
  }

  async append(path: string, bytes: Uint8Array, options?: AppendOptions): Promise<number> {
    assertValidPath(path);
    assertValidExpectedSize(options?.expectedSize);
    return this.run(path, `append to ${path}`, async () => {
      const transaction = await this.transaction([FILES_STORE, CHUNKS_STORE], 'readwrite');
      const committed = awaitTransaction(transaction);
      // A request failure also aborts the transaction; the failure is reported once, below.
      committed.catch(() => undefined);
      const currentSize = (await getFileRecord(transaction, path))?.size ?? 0;
      const expectedSize = options?.expectedSize;
      if (expectedSize !== undefined && expectedSize !== currentSize) {
        transaction.abort();
        throw new SizeMismatchError(path, expectedSize, currentSize);
      }
      const newSize = currentSize + bytes.length;
      putChunks(transaction, path, currentSize, bytes);
      transaction.objectStore(FILES_STORE).put({ path, size: newSize } satisfies FileRecord);
      await committed;
      return newSize;
    });
  }

  async writeAtomic(path: string, bytes: Uint8Array): Promise<void> {
    assertValidPath(path);
    return this.run(path, `write ${path}`, async () => {
      const transaction = await this.transaction([FILES_STORE, CHUNKS_STORE], 'readwrite');
      transaction.objectStore(CHUNKS_STORE).delete(chunkRangeOfPath(path));
      putChunks(transaction, path, 0, bytes);
      transaction.objectStore(FILES_STORE).put({ path, size: bytes.length } satisfies FileRecord);
      await awaitTransaction(transaction);
    });
  }

  async remove(path: string): Promise<void> {
    assertValidPath(path);
    return this.run(path, `remove ${path}`, async () => {
      const transaction = await this.transaction([FILES_STORE, CHUNKS_STORE], 'readwrite');
      transaction.objectStore(CHUNKS_STORE).delete(chunkRangeOfPath(path));
      transaction.objectStore(FILES_STORE).delete(path);
      await awaitTransaction(transaction);
    });
  }

  /** Waits for operations in flight, then closes the database connection. */
  async close(): Promise<void> {
    this.isClosed = true;
    await this.queue.whenIdle();
    const database = await this.database?.catch(() => null);
    database?.close();
    this.database = null;
  }

  private run<Result>(
    path: string,
    action: string,
    operation: () => Promise<Result>,
  ): Promise<Result> {
    return this.queue.run(path, () => withStorageErrors(action, operation));
  }

  private async transaction(
    storeNames: string[],
    mode: IDBTransactionMode,
  ): Promise<IDBTransaction> {
    if (this.isClosed) {
      throw new NotebookStorageError('unavailable', `${this.databaseName} has been closed`);
    }
    this.database ??= openIndexedDb(
      this.indexedDb ?? defaultIndexedDb(),
      this.databaseName,
      DATABASE_VERSION,
      (database) => {
        database.createObjectStore(FILES_STORE, { keyPath: 'path' });
        database.createObjectStore(CHUNKS_STORE);
      },
    );
    let database: IDBDatabase;
    try {
      database = await this.database;
    } catch (error) {
      // Do not cache a failed open: the next operation should try again.
      this.database = null;
      throw error;
    }
    try {
      return database.transaction(storeNames, mode);
    } catch (error) {
      // The connection was closed underneath us (another tab upgraded or deleted the database).
      this.database = null;
      throw error;
    }
  }
}

function getFileRecord(transaction: IDBTransaction, path: string): Promise<FileRecord | undefined> {
  return awaitRequest(transaction.objectStore(FILES_STORE).get(path)) as Promise<
    FileRecord | undefined
  >;
}

function chunkRangeOfPath(path: string): IDBKeyRange {
  return IDBKeyRange.bound([path, 0], [path, Number.MAX_SAFE_INTEGER]);
}

function chunkOffsetOfKey(key: IDBValidKey | undefined): number | null {
  if (Array.isArray(key) && typeof key[1] === 'number') {
    return key[1];
  }
  return null;
}

function putChunks(
  transaction: IDBTransaction,
  path: string,
  fileOffset: number,
  bytes: Uint8Array,
): void {
  const chunks = transaction.objectStore(CHUNKS_STORE);
  for (let start = 0; start < bytes.length; start += MAX_CHUNK_BYTES) {
    // `slice` copies, so the stored value is independent of the caller's buffer.
    chunks.put(bytes.slice(start, start + MAX_CHUNK_BYTES), [path, fileOffset + start]);
  }
}
