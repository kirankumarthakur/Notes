import type { ByteRange, FileEntry } from '@inkleaf/storage';
import { MemoryFileSystem } from '@inkleaf/storage';
import { assertStorePath, FileSystemRemoteStore } from './file-system-remote-store';
import type { RemoteStore } from './remote-store';
import { RemoteNotebookMissingError } from './remote-store';

/**
 * A remote store held in memory, for tests and the sync simulation. It behaves like the sync
 * server: the notebook has to be created with `ensureNotebook` before it accepts files.
 */
export class MemoryRemoteStore implements RemoteStore {
  /** The files the store holds, for tests to inspect or tamper with. */
  readonly fileSystem: MemoryFileSystem;
  private readonly store: FileSystemRemoteStore;
  private hasNotebook = false;

  constructor(fileSystem: MemoryFileSystem = new MemoryFileSystem()) {
    this.fileSystem = fileSystem;
    this.store = new FileSystemRemoteStore(fileSystem);
  }

  async ensureNotebook(): Promise<void> {
    this.hasNotebook = true;
  }

  async list(): Promise<FileEntry[]> {
    this.assertNotebookExists();
    return this.store.list();
  }

  async read(path: string, range?: ByteRange): Promise<Uint8Array | null> {
    const bytes = await this.store.read(path, range);
    return this.hasNotebook ? bytes : null;
  }

  async append(path: string, offset: number, bytes: Uint8Array): Promise<number> {
    this.assertNotebookExists();
    return this.store.append(path, offset, bytes);
  }

  async writeWhole(path: string, bytes: Uint8Array): Promise<void> {
    this.assertNotebookExists();
    return this.store.writeWhole(path, bytes);
  }

  async remove(path: string): Promise<void> {
    assertStorePath(path);
    if (this.hasNotebook) {
      await this.store.remove(path);
    }
  }

  private assertNotebookExists(): void {
    if (!this.hasNotebook) {
      throw new RemoteNotebookMissingError();
    }
  }
}
