import type { ByteRange, FileEntry } from '@inkleaf/storage';

/**
 * The port to the far side of a sync: a store of the same notebook files somewhere else.
 *
 * It mirrors `NotebookFileSystem`, with appends always explicit about the offset they apply at,
 * so a retried or duplicated request can never write the same bytes twice.
 *
 * A store holds only what the format defines (specification §2): segments are appended to,
 * the manifest and assets are published whole, and nothing is ever truncated or overwritten
 * with different bytes. Every method rejects with {@link RemoteRejectedError} for a path that is
 * not a valid notebook path or names a hidden file (a dot-name or `*.tmp`), and — except `read`
 * and `remove`, which treat it as "no such file" — with {@link RemoteNotebookMissingError} when
 * the remote notebook has not been created.
 * Any method may reject with {@link RemoteUnauthorizedError} or {@link RemoteUnavailableError}.
 */
export interface RemoteStore {
  /** Creates the remote notebook if it does not exist. Idempotent. */
  ensureNotebook(): Promise<void>;

  /** Every file in the remote notebook. */
  list(): Promise<FileEntry[]>;

  /** Bytes of a remote file in the given range, or `null` if it does not exist. */
  read(path: string, range?: ByteRange): Promise<Uint8Array | null>;

  /**
   * Appends `bytes` at exactly `offset`, creating the file when `offset` is 0. Only segment
   * files (`*.ilog`, `*.isnap` in a document directory) can be appended to.
   *
   * - If the remote file's size equals `offset`, the bytes are appended.
   * - Otherwise the store rejects with {@link OffsetMismatchError} carrying its actual size, and
   *   writes nothing.
   *
   * Resolves with the remote file's size afterwards.
   */
  append(path: string, offset: number, bytes: Uint8Array): Promise<number>;

  /**
   * Publishes a whole file atomically — how assets and the manifest travel, and accepted for
   * nothing else. The remote verifies an asset's bytes against the hash in its path and rejects
   * a mismatch. The manifest is written once: publishing the same bytes again is a no-op, and
   * different bytes are rejected.
   */
  writeWhole(path: string, bytes: Uint8Array): Promise<void>;

  /** Deletes a file. Deleting a missing file is not an error. */
  remove(path: string): Promise<void>;
}

/** The remote file is not the length the caller assumed. Plan that path again from `actualSize`. */
export class OffsetMismatchError extends Error {
  constructor(
    readonly path: string,
    readonly expectedOffset: number,
    readonly actualSize: number,
  ) {
    super(`Offset mismatch for ${path}: expected ${expectedOffset}, remote has ${actualSize}`);
    this.name = 'OffsetMismatchError';
  }
}

/** The remote refused the credentials. */
export class RemoteUnauthorizedError extends Error {
  constructor() {
    super('The sync server rejected the access token');
    this.name = 'RemoteUnauthorizedError';
  }
}

/** The remote rejected the request as invalid (a bad path, an asset that fails its hash). */
export class RemoteRejectedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RemoteRejectedError';
  }
}

/** The remote notebook has not been created, or no longer exists. Call `ensureNotebook`. */
export class RemoteNotebookMissingError extends RemoteRejectedError {
  constructor() {
    super('The remote notebook does not exist');
    this.name = 'RemoteNotebookMissingError';
  }
}

/** The remote could not be reached or answered with a server error. Safe to retry later. */
export class RemoteUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RemoteUnavailableError';
  }
}
