import {
  assertValidExpectedSize,
  assertValidRange,
  concatBytes,
  isHiddenPath,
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
  NotebookStorageError,
  SizeMismatchError,
} from './notebook-file-system';
import { PathQueue } from './path-queue';

export interface MemoryFileSystemOptions {
  /**
   * Total bytes the file system will hold before writes fail with `quota-exceeded`. Unlimited
   * by default; lets tests and ephemeral notebooks exercise a full device.
   */
  readonly quotaBytes?: number;
}

/**
 * A notebook held in a `Map`. The reference implementation of the port: tests, the sync
 * simulation and ephemeral notebooks use it, and the other adapters are measured against it.
 */
export class MemoryFileSystem implements NotebookFileSystem {
  private readonly files = new Map<string, Uint8Array>();
  private readonly queue = new PathQueue();
  private readonly quotaBytes: number;

  constructor(options: MemoryFileSystemOptions = {}) {
    this.quotaBytes = options.quotaBytes ?? Number.POSITIVE_INFINITY;
  }

  /**
   * An independent copy of the notebook as it is now: what a duplicated folder, or a folder
   * restored from a backup, holds.
   */
  clone(): MemoryFileSystem {
    const copy = new MemoryFileSystem({ quotaBytes: this.quotaBytes });
    for (const [path, bytes] of this.files) {
      copy.files.set(path, bytes);
    }
    return copy;
  }

  /** Bytes currently stored across all files, hidden ones included. */
  get totalBytes(): number {
    let total = 0;
    for (const bytes of this.files.values()) {
      total += bytes.length;
    }
    return total;
  }

  async list(prefix: string): Promise<FileEntry[]> {
    assertValidPrefix(prefix);
    const entries: FileEntry[] = [];
    for (const [path, bytes] of this.files) {
      if (path.startsWith(prefix) && !isHiddenPath(path)) {
        entries.push({ path, size: bytes.length });
      }
    }
    return entries;
  }

  async read(path: string, range?: ByteRange): Promise<Uint8Array | null> {
    assertValidPath(path);
    assertValidRange(range);
    return this.queue.run(path, async () => {
      const bytes = this.files.get(path);
      if (bytes === undefined) {
        return null;
      }
      const { start, end } = resolveRange(range, bytes.length);
      return bytes.slice(start, end);
    });
  }

  async append(path: string, bytes: Uint8Array, options?: AppendOptions): Promise<number> {
    assertValidPath(path);
    assertValidExpectedSize(options?.expectedSize);
    return this.queue.run(path, async () => {
      const existing = this.files.get(path) ?? new Uint8Array(0);
      const expectedSize = options?.expectedSize;
      if (expectedSize !== undefined && expectedSize !== existing.length) {
        throw new SizeMismatchError(path, expectedSize, existing.length);
      }
      this.assertWithinQuota(bytes.length);
      this.files.set(path, concatBytes([existing, bytes]));
      return existing.length + bytes.length;
    });
  }

  async writeAtomic(path: string, bytes: Uint8Array): Promise<void> {
    assertValidPath(path);
    return this.queue.run(path, async () => {
      const replacedLength = this.files.get(path)?.length ?? 0;
      this.assertWithinQuota(bytes.length - replacedLength);
      this.files.set(path, bytes.slice());
    });
  }

  async remove(path: string): Promise<void> {
    assertValidPath(path);
    return this.queue.run(path, async () => {
      this.files.delete(path);
    });
  }

  private assertWithinQuota(additionalBytes: number): void {
    if (this.totalBytes + additionalBytes > this.quotaBytes) {
      throw new NotebookStorageError('quota-exceeded', 'The in-memory notebook is full');
    }
  }
}
