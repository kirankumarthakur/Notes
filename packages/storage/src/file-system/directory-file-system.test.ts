import { describe, expect, it } from 'vitest';
import { MemoryDirectoryHandle } from '../testing/memory-directory-handle';
import type { DirectoryHandleLike } from './directory-file-system';
import { DirectoryFileSystem } from './directory-file-system';
import { describeFileSystemContract } from './file-system-contract';
import { NotebookStorageError } from './notebook-file-system';

describeFileSystemContract('DirectoryFileSystem (handles with move)', async () => ({
  fileSystem: new DirectoryFileSystem(new MemoryDirectoryHandle({ supportsMove: true })),
}));

describeFileSystemContract('DirectoryFileSystem (handles without move)', async () => ({
  fileSystem: new DirectoryFileSystem(new MemoryDirectoryHandle({ supportsMove: false })),
}));

type IsAssignable<Source, Target> = Source extends Target ? true : false;
/** Fails to compile if a browser's directory handle could not be passed to the adapter. */
const acceptsPlatformHandle: IsAssignable<FileSystemDirectoryHandle, DirectoryHandleLike> = true;

describe('DirectoryFileSystem', () => {
  it('accepts the platform’s FileSystemDirectoryHandle (checked by the compiler)', () => {
    expect(acceptsPlatformHandle).toBe(true);
  });

  it.each([true, false])(
    'leaves no temporary file behind after an atomic write (move: %s)',
    async (supportsMove) => {
      const root = new MemoryDirectoryHandle({ supportsMove });
      const fileSystem = new DirectoryFileSystem(root);
      await fileSystem.writeAtomic('inkleaf.json', Uint8Array.of(1));
      await fileSystem.writeAtomic('inkleaf.json', Uint8Array.of(2, 3));
      expect(root.childNames()).toEqual(['inkleaf.json']);
      expect(await fileSystem.read('inkleaf.json')).toEqual(Uint8Array.of(2, 3));
    },
  );

  it('removes directories that a remove left empty, and only those', async () => {
    const root = new MemoryDirectoryHandle();
    const fileSystem = new DirectoryFileSystem(root);
    await fileSystem.append('pages/abc/one.ilog', Uint8Array.of(1));
    await fileSystem.append('pages/abc/two.ilog', Uint8Array.of(2));
    await fileSystem.append('pages/abd/one.ilog', Uint8Array.of(3));

    await fileSystem.remove('pages/abc/one.ilog');
    expect((await root.getDirectoryHandle('pages')).childNames()).toEqual(['abc', 'abd']);
    await fileSystem.remove('pages/abc/two.ilog');
    expect((await root.getDirectoryHandle('pages')).childNames()).toEqual(['abd']);
    await fileSystem.remove('pages/abd/one.ilog');
    expect(root.childNames()).toEqual([]);
  });

  it('treats a file where a directory is expected as a missing path when reading', async () => {
    const fileSystem = new DirectoryFileSystem(new MemoryDirectoryHandle());
    await fileSystem.append('pages', Uint8Array.of(1));
    expect(await fileSystem.read('pages/abc/one.ilog')).toBeNull();
    expect(await fileSystem.list('pages/abc/')).toEqual([]);
  });

  it.each([
    ['NotAllowedError', 'permission-required'],
    ['SecurityError', 'permission-required'],
    ['QuotaExceededError', 'quota-exceeded'],
    ['NotFoundError', 'not-found'],
    ['InvalidStateError', 'unavailable'],
  ])('maps a %s from the platform to %s', async (domExceptionName, reason) => {
    const root = new MemoryDirectoryHandle();
    const fileSystem = new DirectoryFileSystem(root);
    await fileSystem.append('index/a.ilog', Uint8Array.of(1));
    root.failWith(domExceptionName);

    const failures = await Promise.all([
      fileSystem.append('index/b.ilog', Uint8Array.of(2)).catch((error) => error),
      fileSystem.writeAtomic('inkleaf.json', Uint8Array.of(2)).catch((error) => error),
      fileSystem.list('').catch((error) => error),
    ]);
    for (const failure of failures) {
      expect(failure).toBeInstanceOf(NotebookStorageError);
      expect(failure).toMatchObject({ reason });
      expect((failure as NotebookStorageError).cause).toBeInstanceOf(DOMException);
    }

    // Access comes back (the user re-granted the folder): nothing was lost or half-written.
    root.failWith(null);
    expect(await fileSystem.list('')).toEqual([{ path: 'index/a.ilog', size: 1 }]);
  });
});
