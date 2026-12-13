import type { ByteRange, FileEntry, NotebookFileSystem } from '@inkleaf/storage';
import {
  assertValidPath,
  classifyPath,
  InvalidPathError,
  isAssetContent,
  isHiddenFileName,
  NotebookStorageError,
  SizeMismatchError,
} from '@inkleaf/storage';
import type { RemoteStore } from './remote-store';
import {
  OffsetMismatchError,
  RemoteNotebookMissingError,
  RemoteRejectedError,
  RemoteUnavailableError,
} from './remote-store';

export interface FileSystemRemoteStoreOptions {
  /**
   * Creates the notebook's root where the file system needs one to exist (a directory on disk).
   * Without it the notebook is taken to exist already.
   */
  readonly ensureRoot?: () => Promise<void>;
}

/**
 * A {@link RemoteStore} over any {@link NotebookFileSystem}: the far side of a sync as a plain
 * folder. The sync server serves one of these per notebook, and a notebook can be synchronised
 * straight into another file system through it.
 *
 * This is where a store's rules are enforced: segments are only appended to at the stated
 * offset, the manifest and assets are only published whole and verified, and nothing is
 * truncated or replaced with different bytes.
 */
export class FileSystemRemoteStore implements RemoteStore {
  constructor(
    private readonly fileSystem: NotebookFileSystem,
    private readonly options: FileSystemRemoteStoreOptions = {},
  ) {}

  async ensureNotebook(): Promise<void> {
    await this.run('create the notebook', async () => {
      await this.options.ensureRoot?.();
    });
  }

  list(): Promise<FileEntry[]> {
    return this.run('list the notebook', () => this.fileSystem.list(''));
  }

  async read(path: string, range?: ByteRange): Promise<Uint8Array | null> {
    assertStorePath(path);
    assertValidRemoteRange(range);
    try {
      return await this.run(`read ${path}`, () => this.fileSystem.read(path, range));
    } catch (error) {
      if (error instanceof RemoteNotebookMissingError) {
        return null;
      }
      throw error;
    }
  }

  async append(path: string, offset: number, bytes: Uint8Array): Promise<number> {
    assertStorePath(path);
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new RemoteRejectedError(`Not a valid append offset: ${String(offset)}`);
    }
    if (classifyPath(path).kind !== 'segment') {
      throw new RemoteRejectedError(`Only segment files can be appended to, not ${path}`);
    }
    return this.run(`append to ${path}`, async () => {
      try {
        return await this.fileSystem.append(path, bytes, { expectedSize: offset });
      } catch (error) {
        if (error instanceof SizeMismatchError) {
          throw new OffsetMismatchError(path, offset, error.actualSize);
        }
        throw error;
      }
    });
  }

  async writeWhole(path: string, bytes: Uint8Array): Promise<void> {
    assertStorePath(path);
    const classified = classifyPath(path);
    if (classified.kind === 'asset') {
      if (!(await isAssetContent(classified.hash, bytes))) {
        throw new RemoteRejectedError(`The bytes sent for ${path} do not match its hash`);
      }
      await this.run(`write ${path}`, async () => {
        // Content-addressed: a file of the right size under this name already is the asset.
        if ((await this.sizeOf(path)) !== bytes.length) {
          await this.fileSystem.writeAtomic(path, bytes);
        }
      });
    } else if (classified.kind === 'manifest') {
      await this.run(`write ${path}`, async () => {
        const existing = await this.fileSystem.read(path);
        if (existing === null) {
          await this.fileSystem.writeAtomic(path, bytes);
        } else if (!areEqualBytes(existing, bytes)) {
          throw new RemoteRejectedError(
            'The remote notebook already has a different manifest; it is written only once',
          );
        }
      });
    } else {
      throw new RemoteRejectedError(
        `Only the manifest and assets can be written whole, not ${path}`,
      );
    }
  }

  async remove(path: string): Promise<void> {
    assertStorePath(path);
    try {
      await this.run(`remove ${path}`, () => this.fileSystem.remove(path));
    } catch (error) {
      if (!(error instanceof RemoteNotebookMissingError)) {
        throw error;
      }
    }
  }

  private async sizeOf(path: string): Promise<number | null> {
    const entries = await this.fileSystem.list(path);
    return entries.find((entry) => entry.path === path)?.size ?? null;
  }

  /** Runs a file-system operation, reporting its failures as the port's errors. */
  private async run<Result>(action: string, operation: () => Promise<Result>): Promise<Result> {
    try {
      return await operation();
    } catch (error) {
      throw toRemoteError(error, action);
    }
  }
}

function toRemoteError(error: unknown, action: string): Error {
  if (
    error instanceof OffsetMismatchError ||
    error instanceof RemoteRejectedError ||
    error instanceof RemoteUnavailableError
  ) {
    return error;
  }
  if (error instanceof InvalidPathError) {
    return new RemoteRejectedError(error.message);
  }
  if (error instanceof NotebookStorageError && error.reason === 'not-found') {
    return new RemoteNotebookMissingError();
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new RemoteUnavailableError(`The store could not ${action}: ${detail}`, { cause: error });
}

/**
 * Validates a path a client names in a store: a valid notebook path that is not hidden.
 * @throws RemoteRejectedError
 */
export function assertStorePath(path: string): void {
  try {
    assertValidPath(path);
  } catch {
    throw new RemoteRejectedError(`Not a valid notebook path: ${JSON.stringify(path)}`);
  }
  if (path.split('/').some(isHiddenFileName)) {
    throw new RemoteRejectedError(`Hidden files are not part of a notebook: ${path}`);
  }
}

function assertValidRemoteRange(range: ByteRange | undefined): void {
  for (const value of [range?.offset ?? 0, range?.length ?? 0]) {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RemoteRejectedError(`Not a valid byte range: ${JSON.stringify(range)}`);
    }
  }
}

function areEqualBytes(first: Uint8Array, second: Uint8Array): boolean {
  if (first.length !== second.length) {
    return false;
  }
  for (let index = 0; index < first.length; index += 1) {
    if (first[index] !== second[index]) {
      return false;
    }
  }
  return true;
}
