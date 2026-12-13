import type {
  AppendOptions,
  ByteRange,
  FileEntry,
  NotebookFileSystem,
} from '../file-system/notebook-file-system';

/** A pass-through file system that measures the traffic through it. */
export class CountingFileSystem implements NotebookFileSystem {
  listCount = 0;
  readCount = 0;
  bytesRead = 0;
  appendCount = 0;
  bytesWritten = 0;
  removeCount = 0;
  /** Every path read since the last `resetCounts`, in order. */
  readPaths: string[] = [];

  constructor(private readonly inner: NotebookFileSystem) {}

  resetCounts(): void {
    this.listCount = 0;
    this.readCount = 0;
    this.bytesRead = 0;
    this.appendCount = 0;
    this.bytesWritten = 0;
    this.removeCount = 0;
    this.readPaths = [];
  }

  list(prefix: string): Promise<FileEntry[]> {
    this.listCount += 1;
    return this.inner.list(prefix);
  }

  async read(path: string, range?: ByteRange): Promise<Uint8Array | null> {
    this.readCount += 1;
    this.readPaths.push(path);
    const bytes = await this.inner.read(path, range);
    this.bytesRead += bytes?.length ?? 0;
    return bytes;
  }

  async append(path: string, bytes: Uint8Array, options?: AppendOptions): Promise<number> {
    const size = await this.inner.append(path, bytes, options);
    this.appendCount += 1;
    this.bytesWritten += bytes.length;
    return size;
  }

  async writeAtomic(path: string, bytes: Uint8Array): Promise<void> {
    await this.inner.writeAtomic(path, bytes);
    this.bytesWritten += bytes.length;
  }

  remove(path: string): Promise<void> {
    this.removeCount += 1;
    return this.inner.remove(path);
  }
}
