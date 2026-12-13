import { randomBytes } from 'node:crypto';
import type { FileHandle } from 'node:fs/promises';
import { mkdir, open, readdir, realpath, rename, rmdir, stat, unlink } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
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
  InvalidPathError,
  isHiddenFileName,
  NotebookStorageError,
  SizeMismatchError,
} from './notebook-file-system';
import { PathQueue } from './path-queue';
import { errnoCode, withStorageErrors } from './storage-error-mapping';

/** `errno` codes that mean "there is no file at this path". */
const MISSING_FILE_CODES = new Set(['ENOENT', 'ENOTDIR', 'EISDIR']);

/**
 * A notebook in a directory, through Node's `fs/promises`: what the sync server and command-line
 * tooling use.
 *
 * Operations are serialised per path within this instance, which is the only writer the sync
 * server runs. The root must exist (see {@link ensureRoot}); a root that has disappeared is
 * reported as `not-found` rather than silently recreated.
 */
export class NodeFileSystem implements NotebookFileSystem {
  private readonly queue = new PathQueue();
  private readonly rootDirectory: string;

  constructor(rootDirectory: string) {
    this.rootDirectory = resolve(rootDirectory);
  }

  /** Creates the root directory if it does not exist yet. */
  async ensureRoot(): Promise<void> {
    await withStorageErrors(`create ${this.rootDirectory}`, () =>
      mkdir(this.rootDirectory, { recursive: true }),
    );
  }

  async list(prefix: string): Promise<FileEntry[]> {
    assertValidPrefix(prefix);
    return withStorageErrors(`list ${prefix}`, async () => {
      await this.assertRootExists();
      const directoryPath = directoryOfPrefix(prefix);
      if (directoryPath.split('/').some(isHiddenFileName)) {
        return [];
      }
      const entries: FileEntry[] = [];
      await this.collectEntries(directoryPath, prefix, entries);
      return entries;
    });
  }

  async read(path: string, range?: ByteRange): Promise<Uint8Array | null> {
    assertValidPath(path);
    assertValidRange(range);
    return this.run(path, `read ${path}`, async () => {
      const absolutePath = await this.resolveInsideRoot(path);
      let handle: FileHandle;
      try {
        handle = await open(absolutePath, 'r');
      } catch (error) {
        if (isMissingFileError(error)) {
          return null;
        }
        throw error;
      }
      try {
        const { size } = await handle.stat();
        const { start, end } = resolveRange(range, size);
        const bytes = new Uint8Array(end - start);
        let bytesRead = 0;
        while (bytesRead < bytes.length) {
          const result = await handle.read(
            bytes,
            bytesRead,
            bytes.length - bytesRead,
            start + bytesRead,
          );
          if (result.bytesRead === 0) {
            break;
          }
          bytesRead += result.bytesRead;
        }
        return bytesRead === bytes.length ? bytes : bytes.slice(0, bytesRead);
      } catch (error) {
        if (errnoCode(error) === 'EISDIR') {
          return null;
        }
        throw error;
      } finally {
        await handle.close();
      }
    });
  }

  async append(path: string, bytes: Uint8Array, options?: AppendOptions): Promise<number> {
    assertValidPath(path);
    assertValidExpectedSize(options?.expectedSize);
    return this.run(path, `append to ${path}`, async () => {
      const absolutePath = await this.resolveInsideRoot(path);
      await this.assertRootExists();
      const expectedSize = options?.expectedSize;
      if (expectedSize !== undefined) {
        const currentSize = await sizeOfFile(absolutePath);
        if (currentSize !== expectedSize) {
          throw new SizeMismatchError(path, expectedSize, currentSize);
        }
      }
      const handle = await openCreatingParents(absolutePath, 'a');
      let sizeBefore: number;
      let sizeAfter: number;
      try {
        sizeBefore = (await handle.stat()).size;
        await handle.writeFile(bytes);
        // The promise resolves only once the bytes would survive a power cut.
        await handle.datasync();
        sizeAfter = (await handle.stat()).size;
      } finally {
        await handle.close();
      }
      if (sizeBefore === 0) {
        // Probably a new file: its directory entry has to be durable too.
        await syncDirectory(dirname(absolutePath));
      }
      return sizeAfter;
    });
  }

  async writeAtomic(path: string, bytes: Uint8Array): Promise<void> {
    assertValidPath(path);
    return this.run(path, `write ${path}`, async () => {
      const absolutePath = await this.resolveInsideRoot(path);
      await this.assertRootExists();
      const temporaryPath = `${absolutePath}.${randomBytes(6).toString('hex')}.tmp`;
      const handle = await openCreatingParents(temporaryPath, 'wx');
      try {
        await handle.writeFile(bytes);
        await handle.datasync();
        await handle.close();
        await rename(temporaryPath, absolutePath);
        await syncDirectory(dirname(absolutePath));
      } catch (error) {
        await handle.close().catch(() => undefined);
        await unlink(temporaryPath).catch(() => undefined);
        throw error;
      }
    });
  }

  async remove(path: string): Promise<void> {
    assertValidPath(path);
    return this.run(path, `remove ${path}`, async () => {
      const absolutePath = await this.resolveInsideRoot(path);
      try {
        await unlink(absolutePath);
      } catch (error) {
        if (isMissingFileError(error)) {
          return;
        }
        throw error;
      }
      await this.removeEmptyDirectories(dirname(absolutePath));
    });
  }

  private run<Result>(
    path: string,
    action: string,
    operation: () => Promise<Result>,
  ): Promise<Result> {
    return this.queue.run(path, () => withStorageErrors(action, operation));
  }

  /**
   * The absolute location of a notebook path, after checking that symbolic links on the way do
   * not lead outside the root. `assertValidPath` already excludes `..`; a link is the remaining
   * way out.
   * @throws InvalidPathError
   */
  private async resolveInsideRoot(path: string): Promise<string> {
    const absolutePath = join(this.rootDirectory, ...path.split('/'));
    const realRoot = await realPathOrNull(this.rootDirectory);
    if (realRoot === null) {
      return absolutePath;
    }
    // Check the deepest part of the path that exists; what does not exist yet cannot be a link.
    let existing = absolutePath;
    let realExisting = await realPathOrNull(existing);
    while (realExisting === null && existing !== this.rootDirectory) {
      existing = dirname(existing);
      realExisting = await realPathOrNull(existing);
    }
    if (
      realExisting !== null &&
      realExisting !== realRoot &&
      !realExisting.startsWith(realRoot + sep)
    ) {
      throw new InvalidPathError(path);
    }
    return absolutePath;
  }

  private async assertRootExists(): Promise<void> {
    try {
      await stat(this.rootDirectory);
    } catch (error) {
      if (errnoCode(error) === 'ENOENT') {
        throw new NotebookStorageError(
          'not-found',
          `The notebook directory ${this.rootDirectory} does not exist`,
          { cause: error },
        );
      }
      throw error;
    }
  }

  private async collectEntries(
    directoryPath: string,
    prefix: string,
    entries: FileEntry[],
  ): Promise<void> {
    const absoluteDirectory = join(this.rootDirectory, ...directoryPath.split('/'));
    let children;
    try {
      children = await readdir(absoluteDirectory, { withFileTypes: true });
    } catch (error) {
      if (isMissingFileError(error)) {
        return;
      }
      throw error;
    }
    await Promise.all(
      children.map(async (child) => {
        if (isHiddenFileName(child.name)) {
          return;
        }
        const path = directoryPath === '' ? child.name : `${directoryPath}/${child.name}`;
        if (child.isFile()) {
          if (!path.startsWith(prefix)) {
            return;
          }
          const size = await sizeOfFile(join(absoluteDirectory, child.name));
          entries.push({ path, size });
        } else if (child.isDirectory()) {
          // Descend only where the subtree can still match the prefix. Symbolic links are not
          // followed: they are not part of a notebook.
          const subtreePrefix = `${path}/`;
          if (subtreePrefix.startsWith(prefix) || prefix.startsWith(subtreePrefix)) {
            await this.collectEntries(path, prefix, entries);
          }
        }
      }),
    );
  }

  /**
   * Removes `directory` and then its ancestors while they are empty, stopping at the root, so a
   * purged page leaves no empty folder behind.
   */
  private async removeEmptyDirectories(directory: string): Promise<void> {
    let current = directory;
    while (current !== this.rootDirectory && current.startsWith(this.rootDirectory + sep)) {
      try {
        await rmdir(current);
      } catch {
        // Not empty, or already gone: either way there is nothing more to tidy.
        return;
      }
      current = dirname(current);
    }
  }
}

function isMissingFileError(error: unknown): boolean {
  const code = errnoCode(error);
  return code !== null && MISSING_FILE_CODES.has(code);
}

async function realPathOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path);
  } catch (error) {
    if (isMissingFileError(error)) {
      return null;
    }
    throw error;
  }
}

async function sizeOfFile(absolutePath: string): Promise<number> {
  try {
    return (await stat(absolutePath)).size;
  } catch (error) {
    if (isMissingFileError(error)) {
      return 0;
    }
    throw error;
  }
}

/** Makes a directory's entries durable. Not every platform can sync a directory; that is fine. */
async function syncDirectory(absoluteDirectory: string): Promise<void> {
  let handle: FileHandle;
  try {
    handle = await open(absoluteDirectory, 'r');
  } catch {
    return;
  }
  try {
    await handle.sync();
  } catch {
    // Unsupported here (Windows): the file's own data was synced, which is what can be done.
  } finally {
    await handle.close();
  }
}

async function openCreatingParents(absolutePath: string, flags: string): Promise<FileHandle> {
  // Two attempts: a concurrent `remove` may prune the parent between `mkdir` and `open`.
  for (let attempt = 0; ; attempt += 1) {
    await mkdir(dirname(absolutePath), { recursive: true });
    try {
      return await open(absolutePath, flags);
    } catch (error) {
      if (errnoCode(error) !== 'ENOENT' || attempt > 0) {
        throw error;
      }
    }
  }
}
