/**
 * The port through which every byte of a notebook is read and written.
 *
 * Paths are relative to the notebook root, use `/` as the separator, never start with `/`, and
 * never contain `.` or `..` segments. Adapters reject anything else with {@link InvalidPathError}.
 *
 * The contract is deliberately tiny — list, read a range, append, write whole, remove — because
 * that is all an append-only format needs, and it is small enough to implement over IndexedDB, a
 * real directory, Node's `fs`, or memory. Failures other than a bad path or a size mismatch are
 * reported as {@link NotebookStorageError}.
 */
export interface NotebookFileSystem {
  /**
   * Every file whose path starts with `prefix` (recursively), in no particular order. An empty
   * prefix lists the whole notebook. Temporary files (`*.tmp`) and dot-files are never listed.
   */
  list(prefix: string): Promise<FileEntry[]>;

  /**
   * Bytes of a file, or `null` if it does not exist. With no range, the whole file; otherwise
   * from `offset` (default 0) for at most `length` bytes (default: to the end). A range starting
   * at or past the end yields an empty array.
   */
  read(path: string, range?: ByteRange): Promise<Uint8Array | null>;

  /**
   * Appends bytes to the end of a file, creating it (and its parent directories) if needed.
   * Appends to one path are applied in call order. Resolves with the file's new size once the
   * bytes are durable.
   *
   * With `expectedSize`, this is compare-and-append: the bytes are written only if the file is
   * currently exactly that long (a missing file has size 0); otherwise it rejects with
   * {@link SizeMismatchError} and writes nothing.
   */
  append(path: string, bytes: Uint8Array, options?: AppendOptions): Promise<number>;

  /**
   * Creates or replaces a whole file atomically: a reader sees the old content or the new, never
   * a mixture.
   */
  writeAtomic(path: string, bytes: Uint8Array): Promise<void>;

  /** Deletes a file. Deleting a missing file is not an error. */
  remove(path: string): Promise<void>;
}

export interface FileEntry {
  readonly path: string;
  readonly size: number;
}

export interface ByteRange {
  readonly offset?: number;
  readonly length?: number;
}

export interface AppendOptions {
  readonly expectedSize?: number;
}

export class InvalidPathError extends Error {
  constructor(readonly path: string) {
    super(`Invalid notebook path: ${JSON.stringify(path)}`);
    this.name = 'InvalidPathError';
  }
}

/** A compare-and-append found the file at a different size than the caller expected. */
export class SizeMismatchError extends Error {
  constructor(
    readonly path: string,
    readonly expectedSize: number,
    readonly actualSize: number,
  ) {
    super(`Size mismatch for ${path}: expected ${expectedSize}, found ${actualSize}`);
    this.name = 'SizeMismatchError';
  }
}

/**
 * Why the storage underneath a notebook failed.
 *
 * - `quota-exceeded`: the device or the browser's quota is full.
 * - `permission-required`: access to the folder has lapsed and needs a user gesture to re-grant.
 * - `not-found`: the notebook's root is gone (folder deleted, database evicted).
 * - `unavailable`: anything else; safe to retry.
 */
export type StorageFailureReason =
  'quota-exceeded' | 'permission-required' | 'not-found' | 'unavailable';

export class NotebookStorageError extends Error {
  constructor(
    readonly reason: StorageFailureReason,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'NotebookStorageError';
  }
}

const PATH_SEGMENT = /^[^/\\\0]+$/;

/**
 * Validates a notebook-relative path and returns it unchanged.
 * @throws InvalidPathError
 */
export function assertValidPath(path: string): string {
  const segments = path.split('/');
  const isValid =
    path.length > 0 &&
    segments.every((segment) => PATH_SEGMENT.test(segment) && segment !== '.' && segment !== '..');
  if (!isValid) {
    throw new InvalidPathError(path);
  }
  return path;
}

/**
 * Validates a listing prefix: empty (the whole notebook) or a valid path, optionally ending in
 * `/`.
 * @throws InvalidPathError
 */
export function assertValidPrefix(prefix: string): string {
  if (prefix !== '') {
    assertValidPath(prefix.endsWith('/') ? prefix.slice(0, -1) : prefix);
  }
  return prefix;
}

/** True for names adapters must hide from `list`: dot-files and in-progress atomic writes. */
export function isHiddenFileName(name: string): boolean {
  return name.startsWith('.') || name.endsWith('.tmp');
}
