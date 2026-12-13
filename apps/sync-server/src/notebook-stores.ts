import { join } from 'node:path';
import { isIdString } from '@inkleaf/core';
import { NodeFileSystem } from '@inkleaf/storage/node';
import { FileSystemRemoteStore } from '@inkleaf/sync';

/** One notebook as the server holds it: its directory, and the store that guards it. */
export interface ServedNotebook {
  readonly fileSystem: NodeFileSystem;
  readonly store: FileSystemRemoteStore;
}

/**
 * The notebooks under the server's data directory, one sub-directory per notebook id.
 *
 * Each notebook gets exactly one file system instance for the life of the process: appends are
 * serialised per path inside an instance, so two requests for one file must go through the same
 * one.
 */
export class NotebookStores {
  private readonly notebooks = new Map<string, ServedNotebook>();

  constructor(private readonly dataDirectory: string) {}

  /**
   * The notebook with this id, whether or not it has been created yet; `null` when the id is
   * not a well-formed notebook id (and so could not safely name a directory).
   */
  get(notebookId: string): ServedNotebook | null {
    if (!isIdString(notebookId)) {
      return null;
    }
    let notebook = this.notebooks.get(notebookId);
    if (notebook === undefined) {
      const fileSystem = new NodeFileSystem(join(this.dataDirectory, notebookId));
      notebook = {
        fileSystem,
        store: new FileSystemRemoteStore(fileSystem, { ensureRoot: () => fileSystem.ensureRoot() }),
      };
      this.notebooks.set(notebookId, notebook);
    }
    return notebook;
  }
}
