import { MemoryFileSystem, NotebookStorageError } from '@inkleaf/storage';
import { interceptCalls } from '@inkleaf/storage/testing';
import { describe, expect, it } from 'vitest';
import { assertStorePath, FileSystemRemoteStore } from './file-system-remote-store';
import {
  RemoteNotebookMissingError,
  RemoteRejectedError,
  RemoteUnavailableError,
} from './remote-store';
import { describeRemoteStoreContract } from './testing/remote-store-contract';

const SEGMENT = 'index/0123456789abcdef-000001-abcdefgh.ilog';

/** A file system that, like a directory on disk, has no root until one is created. */
function createRootlessFileSystem(): {
  fileSystem: MemoryFileSystem;
  ensureRoot: () => Promise<void>;
} {
  let hasRoot = false;
  const fileSystem = interceptCalls(new MemoryFileSystem(), (methodName) => {
    if (
      !hasRoot &&
      (methodName === 'list' || methodName === 'append' || methodName === 'writeAtomic')
    ) {
      throw new NotebookStorageError('not-found', 'The notebook directory does not exist');
    }
  });
  return {
    fileSystem,
    ensureRoot: async () => {
      hasRoot = true;
    },
  };
}

describeRemoteStoreContract('FileSystemRemoteStore', async () => {
  const { fileSystem, ensureRoot } = createRootlessFileSystem();
  return { store: new FileSystemRemoteStore(fileSystem, { ensureRoot }) };
});

describe('FileSystemRemoteStore', () => {
  it('takes the notebook to exist when the file system needs no root', async () => {
    const store = new FileSystemRemoteStore(new MemoryFileSystem());
    expect(await store.list()).toEqual([]);
    expect(await store.append(SEGMENT, 0, Uint8Array.of(1, 2, 3))).toBe(3);
    await expect(store.ensureNotebook()).resolves.toBeUndefined();
  });

  it('reports a missing root as RemoteNotebookMissingError', async () => {
    const { fileSystem } = createRootlessFileSystem();
    const store = new FileSystemRemoteStore(fileSystem);
    await expect(store.list()).rejects.toBeInstanceOf(RemoteNotebookMissingError);
  });

  it.each(['quota-exceeded', 'permission-required', 'unavailable'] as const)(
    'reports a storage failure (%s) as RemoteUnavailableError with its cause',
    async (reason) => {
      const cause = new NotebookStorageError(reason, 'the disk said no');
      const fileSystem = interceptCalls(new MemoryFileSystem(), () => {
        throw cause;
      });
      const store = new FileSystemRemoteStore(fileSystem);
      for (const attempt of [
        store.list(),
        store.read(SEGMENT),
        store.append(SEGMENT, 0, Uint8Array.of(1)),
        store.remove(SEGMENT),
        store.writeWhole('inkleaf.json', Uint8Array.of(123, 125)),
      ]) {
        const failure = await attempt.then(
          () => null,
          (error: unknown) => error,
        );
        expect(failure).toBeInstanceOf(RemoteUnavailableError);
        expect((failure as Error).cause).toBe(cause);
      }
    },
  );

  it('reports a failing ensureRoot as RemoteUnavailableError', async () => {
    const store = new FileSystemRemoteStore(new MemoryFileSystem(), {
      ensureRoot: async () => {
        throw new Error('read-only disk');
      },
    });
    await expect(store.ensureNotebook()).rejects.toBeInstanceOf(RemoteUnavailableError);
  });

  it('does not rewrite an asset that is already there', async () => {
    const inner = new MemoryFileSystem();
    let writeCount = 0;
    const fileSystem = interceptCalls(inner, (methodName) => {
      if (methodName === 'writeAtomic') {
        writeCount += 1;
      }
    });
    const store = new FileSystemRemoteStore(fileSystem);
    const bytes = Uint8Array.of(1, 2, 3);
    // sha256 of 01 02 03
    const path = 'assets/03/039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81';
    await store.writeWhole(path, bytes);
    await store.writeWhole(path, bytes);
    expect(writeCount).toBe(1);
  });
});

describe('assertStorePath', () => {
  it('accepts ordinary notebook paths', () => {
    expect(() => assertStorePath(SEGMENT)).not.toThrow();
    expect(() => assertStorePath('inkleaf.json')).not.toThrow();
    expect(() => assertStorePath('odd name/with spaces')).not.toThrow();
  });

  it.each(['', '/a', 'a/', 'a//b', '..', 'a/../b', '.hidden', 'a/.b/c', 'a/b.tmp', 'a.tmp/b'])(
    'rejects %j',
    (path) => {
      expect(() => assertStorePath(path)).toThrow(RemoteRejectedError);
    },
  );
});
