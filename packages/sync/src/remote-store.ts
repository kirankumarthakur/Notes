import type { FileEntry } from '@inkleaf/storage';

/**
 * The port to the far side of a sync: a store of the same notebook files somewhere else.
 *
 * It mirrors `NotebookFileSystem` but makes appends explicit about the offset they apply at, so
 * a retried or duplicated request can never write the same bytes twice.
 */
export interface RemoteStore {
  /** Every file in the remote notebook. */
  list(): Promise<FileEntry[]>;

  /** Bytes from `fromOffset` to the end, or `null` if the file does not exist remotely. */
  read(path: string, fromOffset: number): Promise<Uint8Array | null>;

  /**
   * Appends `bytes` at exactly `offset`, creating the file when `offset` is 0.
   *
   * - If the remote file's size equals `offset`, the bytes are appended.
   * - If the remote already holds these bytes (its size ≥ `offset + bytes.length`), nothing
   *   happens — the call is idempotent.
   * - Otherwise the store rejects with {@link OffsetMismatchError} carrying its actual size.
   *
   * Resolves with the remote file's size afterwards.
   */
  append(path: string, offset: number, bytes: Uint8Array): Promise<number>;

  /** Deletes a file. Deleting a missing file is not an error. */
  remove(path: string): Promise<void>;
}

/** The remote file is not the length the caller assumed. Re-list and plan again. */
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

/** The remote could not be reached or answered with a server error. Safe to retry later. */
export class RemoteUnavailableError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RemoteUnavailableError';
  }
}
