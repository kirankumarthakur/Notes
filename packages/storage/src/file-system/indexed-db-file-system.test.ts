import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { describe, expect, it } from 'vitest';
import { describeFileSystemContract } from './file-system-contract';
import { IndexedDbFileSystem } from './indexed-db-file-system';
import { NotebookStorageError } from './notebook-file-system';

describeFileSystemContract('IndexedDbFileSystem', async () => {
  const fileSystem = new IndexedDbFileSystem({
    databaseName: 'notebook-under-test',
    indexedDb: new IDBFactory(),
  });
  return { fileSystem, dispose: () => fileSystem.close() };
});

describe('IndexedDbFileSystem', () => {
  it('keeps a notebook across connections to the same database', async () => {
    const indexedDb = new IDBFactory();
    const first = new IndexedDbFileSystem({ databaseName: 'notebook', indexedDb });
    await first.append('index/a.ilog', Uint8Array.of(1, 2, 3));
    await first.close();

    const second = new IndexedDbFileSystem({ databaseName: 'notebook', indexedDb });
    expect(await second.read('index/a.ilog')).toEqual(Uint8Array.of(1, 2, 3));
    expect(await second.append('index/a.ilog', Uint8Array.of(4), { expectedSize: 3 })).toBe(4);
    await second.close();
  });

  it('keeps notebooks in different databases apart', async () => {
    const indexedDb = new IDBFactory();
    const first = new IndexedDbFileSystem({ databaseName: 'one', indexedDb });
    const second = new IndexedDbFileSystem({ databaseName: 'two', indexedDb });
    await first.append('file', Uint8Array.of(1));
    expect(await second.read('file')).toBeNull();
    expect(await second.list('')).toEqual([]);
    await Promise.all([first.close(), second.close()]);
  });

  it('serialises compare-and-append across two connections', async () => {
    const indexedDb = new IDBFactory();
    const first = new IndexedDbFileSystem({ databaseName: 'shared', indexedDb });
    const second = new IndexedDbFileSystem({ databaseName: 'shared', indexedDb });
    const outcomes = await Promise.allSettled([
      first.append('file', Uint8Array.of(1), { expectedSize: 0 }),
      second.append('file', Uint8Array.of(2), { expectedSize: 0 }),
    ]);
    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(await first.read('file')).toHaveLength(1);
    await Promise.all([first.close(), second.close()]);
  });

  it('reports a database it cannot open as a NotebookStorageError and recovers', async () => {
    const indexedDb = new IDBFactory();
    // A database left at a newer schema version cannot be opened at ours.
    await new Promise<void>((resolve, reject) => {
      const request = indexedDb.open('newer', 99);
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });
    const fileSystem = new IndexedDbFileSystem({ databaseName: 'newer', indexedDb });
    const rejection = await fileSystem.append('file', Uint8Array.of(1)).catch((error) => error);
    expect(rejection).toBeInstanceOf(NotebookStorageError);
    expect(rejection).toMatchObject({ reason: 'unavailable' });
    await expect(fileSystem.list('')).rejects.toBeInstanceOf(NotebookStorageError);
    await fileSystem.close();
  });

  it('rejects operations after close', async () => {
    const fileSystem = new IndexedDbFileSystem({
      databaseName: 'closed',
      indexedDb: new IDBFactory(),
    });
    await fileSystem.append('file', Uint8Array.of(1));
    await fileSystem.close();
    await expect(fileSystem.read('file')).rejects.toMatchObject({ reason: 'unavailable' });
  });
});
