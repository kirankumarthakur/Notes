/**
 * The port through which every byte of a notebook is read and written.
 *
 * Paths are relative to the notebook root, use `/` as the separator, never start with `/`, and
 * never contain `.` or `..` segments. Adapters reject anything else with {@link InvalidPathError}.
 *
 * The contract is deliberately tiny — list, read from an offset, append, write whole, remove —
 * because that is all an append-only, single-writer format needs, and it is small enough to
 * implement over IndexedDB, a real directory, Node's `fs`, or memory.
 */
export interface NotebookFileSystem {
  /**
   * Every file whose path starts with `prefix` (recursively), in no particular order. An empty
   * prefix lists the whole notebook. Temporary files (`*.tmp`) and dot-files are never listed.
   */
  list(prefix: string): Promise<FileEntry[]>;

  /**
   * The file's bytes from `fromOffset` (default 0) to its end, or `null` if the file does not
   * exist. Reading at or past the end returns an empty array.
   */
  read(path: string, fromOffset?: number): Promise<Uint8Array | null>;

  /**
   * Appends bytes to the end of a file, creating it (and its parent directories) if needed.
   * Appends to one path are applied in call order. Resolves with the file's new size once the
   * bytes are durable.
   */
  append(path: string, bytes: Uint8Array): Promise<number>;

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

export class InvalidPathError extends Error {
  constructor(path: string) {
    super(`Invalid notebook path: ${JSON.stringify(path)}`);
    this.name = 'InvalidPathError';
  }
}

const SEGMENT_OF_PATH = /^[^/\\\0]+$/;

/**
 * Validates a notebook-relative path and returns it unchanged.
 * @throws InvalidPathError
 */
export function assertValidPath(path: string): string {
  const segments = path.split('/');
  const isValid =
    path.length > 0 &&
    segments.every(
      (segment) => SEGMENT_OF_PATH.test(segment) && segment !== '.' && segment !== '..',
    );
  if (!isValid) {
    throw new InvalidPathError(path);
  }
  return path;
}

/** True for names adapters must hide from `list`: dot-files and in-progress atomic writes. */
export function isHiddenFileName(name: string): boolean {
  return name.startsWith('.') || name.endsWith('.tmp');
}
