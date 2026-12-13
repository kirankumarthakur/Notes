import { createRandomToken } from '@inkleaf/core';
import {
  assertValidExpectedSize,
  assertValidRange,
  directoryOfPrefix,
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
  isHiddenFileName,
  SizeMismatchError,
} from './notebook-file-system';
import { PathQueue } from './path-queue';
import { domExceptionName, withStorageErrors } from './storage-error-mapping';

/*
 * The subset of the File System Access API this adapter uses, declared structurally so that a
 * browser's `FileSystemDirectoryHandle` satisfies it and tests can supply an in-memory one.
 */

export interface EntryHandleLike {
  readonly kind: 'file' | 'directory';
  readonly name: string;
}

export interface FileBlobLike {
  readonly size: number;
  slice(start?: number, end?: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

export interface WritableFileLike {
  write(chunk: { type: 'write'; position: number; data: Uint8Array<ArrayBuffer> }): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
}

export interface FileHandleLike extends EntryHandleLike {
  readonly kind: 'file';
  getFile(): Promise<FileBlobLike>;
  createWritable(options?: { keepExistingData?: boolean }): Promise<WritableFileLike>;
  /** Renames within the same directory, replacing the target. Not available in every browser. */
  move?(name: string): Promise<void>;
}

export interface DirectoryHandleLike extends EntryHandleLike {
  readonly kind: 'directory';
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<DirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FileHandleLike>;
  removeEntry(name: string): Promise<void>;
  values(): AsyncIterable<EntryHandleLike>;
}

const TEMPORARY_NONCE_LENGTH = 8;

/**
 * A notebook in a real folder the user picked, through the File System Access API: the files are
 * visible to the operating system and to any file-sync service.
 *
 * Operations are serialised per path within this instance. Two tabs holding the same folder are
 * not serialised against each other; that is safe for the notebook format, in which each session
 * appends only to files it created.
 */
export class DirectoryFileSystem implements NotebookFileSystem {
  private readonly queue = new PathQueue();

  constructor(private readonly root: DirectoryHandleLike) {}

  async list(prefix: string): Promise<FileEntry[]> {
    assertValidPrefix(prefix);
    return withStorageErrors(`list ${prefix}`, async () => {
      const directoryPath = directoryOfPrefix(prefix);
      if (directoryPath.split('/').some(isHiddenFileName)) {
        return [];
      }
      const directory = await this.findDirectory(directoryPath);
      if (directory === null) {
        return [];
      }
      const entries: FileEntry[] = [];
      await collectEntries(directory, directoryPath, prefix, entries);
      return entries;
    });
  }

  async read(path: string, range?: ByteRange): Promise<Uint8Array | null> {
    assertValidPath(path);
    assertValidRange(range);
    return this.run(path, `read ${path}`, async () => {
      const handle = await this.findFile(path);
      if (handle === null) {
        return null;
      }
      const file = await handle.getFile();
      const { start, end } = resolveRange(range, file.size);
      return new Uint8Array(await file.slice(start, end).arrayBuffer());
    });
  }

  async append(path: string, bytes: Uint8Array, options?: AppendOptions): Promise<number> {
    assertValidPath(path);
    assertValidExpectedSize(options?.expectedSize);
    return this.run(path, `append to ${path}`, async () => {
      const expectedSize = options?.expectedSize;
      const existing = await this.findFile(path);
      const currentSize = existing === null ? 0 : (await existing.getFile()).size;
      if (expectedSize !== undefined && expectedSize !== currentSize) {
        throw new SizeMismatchError(path, expectedSize, currentSize);
      }
      const handle = existing ?? (await this.createFile(path));
      const writable = await handle.createWritable({ keepExistingData: true });
      await writeAndClose(writable, currentSize, bytes);
      return currentSize + bytes.length;
    });
  }

  async writeAtomic(path: string, bytes: Uint8Array): Promise<void> {
    assertValidPath(path);
    return this.run(path, `write ${path}`, async () => {
      const directory = await this.openDirectory(parentOf(path), true);
      const fileName = nameOf(path);
      const temporaryName = `${fileName}.${createRandomToken(TEMPORARY_NONCE_LENGTH)}.tmp`;
      const temporary = await directory.getFileHandle(temporaryName, { create: true });
      if (temporary.move !== undefined) {
        try {
          await writeAndClose(await temporary.createWritable(), 0, bytes);
          await temporary.move(fileName);
          return;
        } catch {
          // Fall through to writing in place: `move` exists but is refused for this folder.
        }
      }
      await directory.removeEntry(temporaryName).catch(() => undefined);
      // Browsers stage a writable in a swap file and replace the target when it is closed, so
      // writing in place is still all-or-nothing where `move` is missing.
      const target = await directory.getFileHandle(fileName, { create: true });
      await writeAndClose(await target.createWritable(), 0, bytes);
    });
  }

  async remove(path: string): Promise<void> {
    assertValidPath(path);
    return this.run(path, `remove ${path}`, async () => {
      const directory = await this.findDirectory(parentOf(path));
      if (directory === null) {
        return;
      }
      try {
        await directory.removeEntry(nameOf(path));
      } catch (error) {
        if (domExceptionName(error) !== 'NotFoundError') {
          throw error;
        }
        return;
      }
      await this.removeEmptyDirectories(parentOf(path));
    });
  }

  private run<Result>(
    path: string,
    action: string,
    operation: () => Promise<Result>,
  ): Promise<Result> {
    return this.queue.run(path, () => withStorageErrors(action, operation));
  }

  /** The directory at `directoryPath` (the root for `''`), created on the way when asked. */
  private async openDirectory(
    directoryPath: string,
    shouldCreate: boolean,
  ): Promise<DirectoryHandleLike> {
    let directory = this.root;
    if (directoryPath === '') {
      return directory;
    }
    for (const name of directoryPath.split('/')) {
      directory = await directory.getDirectoryHandle(name, { create: shouldCreate });
    }
    return directory;
  }

  private async findDirectory(directoryPath: string): Promise<DirectoryHandleLike | null> {
    try {
      return await this.openDirectory(directoryPath, false);
    } catch (error) {
      if (isMissingEntryError(error)) {
        return null;
      }
      throw error;
    }
  }

  private async findFile(path: string): Promise<FileHandleLike | null> {
    try {
      const directory = await this.openDirectory(parentOf(path), false);
      return await directory.getFileHandle(nameOf(path));
    } catch (error) {
      if (isMissingEntryError(error)) {
        return null;
      }
      throw error;
    }
  }

  private async createFile(path: string): Promise<FileHandleLike> {
    try {
      const directory = await this.openDirectory(parentOf(path), true);
      return await directory.getFileHandle(nameOf(path), { create: true });
    } catch (error) {
      if (domExceptionName(error) !== 'NotFoundError') {
        throw error;
      }
      // A concurrent `remove` pruned the parent directory between creating it and creating the
      // file; creating it again settles the race.
      const directory = await this.openDirectory(parentOf(path), true);
      return directory.getFileHandle(nameOf(path), { create: true });
    }
  }

  /**
   * Removes `directoryPath` and then its ancestors while they are empty, so that purging a page
   * does not leave an empty folder behind in the user's synced directory.
   */
  private async removeEmptyDirectories(directoryPath: string): Promise<void> {
    let current = directoryPath;
    while (current !== '') {
      try {
        const directory = await this.openDirectory(current, false);
        if (!(await isEmptyDirectory(directory))) {
          return;
        }
        const parent = await this.openDirectory(parentOf(current), false);
        await parent.removeEntry(nameOf(current));
      } catch {
        // Tidying is best-effort: the file itself is already gone.
        return;
      }
      current = parentOf(current);
    }
  }
}

function parentOf(path: string): string {
  const separatorIndex = path.lastIndexOf('/');
  return separatorIndex === -1 ? '' : path.slice(0, separatorIndex);
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

function isFileHandle(entry: EntryHandleLike): entry is FileHandleLike {
  return entry.kind === 'file';
}

function isDirectoryHandle(entry: EntryHandleLike): entry is DirectoryHandleLike {
  return entry.kind === 'directory';
}

/** `NotFoundError`: nothing by that name. `TypeMismatchError`: a file where a directory was expected, or the reverse. */
function isMissingEntryError(error: unknown): boolean {
  const name = domExceptionName(error);
  return name === 'NotFoundError' || name === 'TypeMismatchError';
}

async function isEmptyDirectory(directory: DirectoryHandleLike): Promise<boolean> {
  for await (const _entry of directory.values()) {
    return false;
  }
  return true;
}

async function writeAndClose(
  writable: WritableFileLike,
  position: number,
  bytes: Uint8Array,
): Promise<void> {
  try {
    // A copy: the stream may hold the chunk after `write` resolves, and the platform type
    // requires a buffer that is not shared.
    await writable.write({ type: 'write', position, data: new Uint8Array(bytes) });
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => undefined);
    throw error;
  }
}

async function collectEntries(
  directory: DirectoryHandleLike,
  directoryPath: string,
  prefix: string,
  entries: FileEntry[],
): Promise<void> {
  const pending: Promise<void>[] = [];
  for await (const entry of directory.values()) {
    if (isHiddenFileName(entry.name)) {
      continue;
    }
    const path = directoryPath === '' ? entry.name : `${directoryPath}/${entry.name}`;
    if (isFileHandle(entry)) {
      if (path.startsWith(prefix)) {
        pending.push(
          entry.getFile().then(
            (file) => {
              entries.push({ path, size: file.size });
            },
            (error: unknown) => {
              // Removed between being listed and being measured: it is simply not there.
              if (!isMissingEntryError(error)) {
                throw error;
              }
            },
          ),
        );
      }
    } else if (isDirectoryHandle(entry)) {
      // Descend only where the subtree can still match the prefix.
      const subtreePrefix = `${path}/`;
      if (subtreePrefix.startsWith(prefix) || prefix.startsWith(subtreePrefix)) {
        pending.push(collectEntries(entry, path, prefix, entries));
      }
    }
  }
  await Promise.all(pending);
}
