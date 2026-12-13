import type {
  NotebookIndex,
  PageDocument,
  PageId,
  ReplicatedDocument,
  TreeNode,
} from '@inkleaf/core';
import { asPageId, createNotebookIndex, createPageDocument } from '@inkleaf/core';
import type { CompactionResult, DocumentLogBinding } from '@inkleaf/storage';
import {
  bindDocumentToLog,
  DocumentLog,
  INDEX_DIRECTORY,
  MemoryFileSystem,
  MemoryReplicaJournal,
  pageDirectory,
  purgeDeletedPages,
} from '@inkleaf/storage';
import type { RemoteStore } from '../remote-store';
import { SnapshotCatalog } from '../snapshot-catalog';
import type { SyncReport } from '../sync-engine';
import { SyncEngine } from '../sync-engine';
import type { CompleteSnapshot } from '../sync-plan';
import { CrashingFileSystem, CrashSwitch, createCrashingJournal } from './crashing-storage';
import type { Carrier, StoreListing } from './durability-oracle';

export interface SimulatedReplicaOptions {
  readonly name: string;
  readonly remote: RemoteStore;
  /** The simulation's clock, in milliseconds. */
  readonly now: () => number;
  /** Small, so that a run produces many sealed segments. */
  readonly segmentTargetBytes: number;
  /** Small, so that transfers take several requests and can be cut in the middle. */
  readonly chunkBytes: number;
  readonly supersededGraceMs: number;
}

/** What happens to the replica journal when the notebook's files are put back from a copy. */
export type JournalFate =
  /** The whole profile was restored: the journal is as old as the files. */
  | 'restored-with-files'
  /** Only the folder was restored: the journal still describes the newer files. */
  | 'kept'
  /** The journal is gone: the replica starts over under a new id. */
  | 'lost';

/** A copy of a replica's storage at one moment. */
export interface ReplicaBackup {
  readonly fileSystem: MemoryFileSystem;
  readonly journal: MemoryReplicaJournal;
}

/** A document a session has open, with the log that persists it. */
export interface OpenDocument<Document extends ReplicatedDocument> {
  readonly document: Document;
  readonly log: DocumentLog;
  readonly binding: DocumentLogBinding;
  readonly directory: string;
}

/** Timers never fire in the simulation: every flush is asked for explicitly. */
const neverSchedule = (): (() => void) => () => undefined;

/**
 * One installation of Inkleaf in the simulation: its own files and journal, and — while a
 * session is open — real documents from `@inkleaf/core` persisted through real document logs.
 * Everything it reads and writes goes through storage that can make the process die at a chosen
 * write.
 */
export class SimulatedReplica {
  readonly name: string;
  readonly crashSwitch = new CrashSwitch();
  private files = new MemoryFileSystem();
  private journal = new MemoryReplicaJournal();
  private engine: SyncEngine | null = null;
  private indexDocument: OpenDocument<NotebookIndex> | null = null;
  private readonly pages = new Map<PageId, OpenDocument<PageDocument>>();

  constructor(private readonly options: SimulatedReplicaOptions) {
    this.name = options.name;
  }

  /** The replica's files as they really are, bypassing the crash switch. */
  get fileSystem(): MemoryFileSystem {
    return this.files;
  }

  /** The open notebook index. @throws Error when no session is open */
  get index(): NotebookIndex {
    return this.openIndex().document;
  }

  /** Starts a session: a fresh process that loads the notebook index from the files. */
  async open(): Promise<void> {
    this.crashSwitch.reset();
    const fileSystem = new CrashingFileSystem(this.files, this.crashSwitch);
    const journal = createCrashingJournal(this.journal, this.crashSwitch);
    await journal.closeOpenSegments();
    this.engine = new SyncEngine({
      local: fileSystem,
      remote: this.options.remote,
      chunkBytes: this.options.chunkBytes,
    });
    this.indexDocument = await this.openDocument(createNotebookIndex(), INDEX_DIRECTORY);
  }

  /** Ends the session the way a closed tab should: everything flushed and sealed. */
  async closeCleanly(): Promise<void> {
    const openDocuments = [
      ...this.pages.values(),
      ...(this.indexDocument ? [this.indexDocument] : []),
    ];
    for (const open of openDocuments) {
      await open.binding.close();
      open.document.destroy();
    }
    this.forgetSession();
  }

  /** Ends the session the way a killed process does: nothing more is written. */
  crash(): void {
    for (const open of [
      ...this.pages.values(),
      ...(this.indexDocument ? [this.indexDocument] : []),
    ]) {
      open.binding.destroy();
      open.document.destroy();
    }
    this.forgetSession();
  }

  /** Puts the files back from `backup`, as a restored folder or profile, and starts a session. */
  async restore(backup: ReplicaBackup, journalFate: JournalFate): Promise<void> {
    this.crash();
    this.files = backup.fileSystem.clone();
    if (journalFate === 'restored-with-files') {
      this.journal = backup.journal.clone();
    } else if (journalFate === 'lost') {
      this.journal = new MemoryReplicaJournal();
    }
    await this.open();
  }

  takeBackup(): ReplicaBackup {
    return { fileSystem: this.files.clone(), journal: this.journal.clone() };
  }

  /** Opens a page's document, loading it from the files, or returns the one already open. */
  async openPage(pageId: PageId): Promise<OpenDocument<PageDocument>> {
    let open = this.pages.get(pageId);
    if (open === undefined) {
      open = await this.openDocument(createPageDocument(pageId), pageDirectory(pageId));
      this.pages.set(pageId, open);
    }
    return open;
  }

  /** Every page the index knows that is not deleted for good, trashed ones included. */
  listPageIds(): PageId[] {
    const pageIds: PageId[] = [];
    const visit = (nodes: readonly TreeNode[]): void => {
      for (const node of nodes) {
        if (node.kind === 'page') {
          pageIds.push(asPageId(node.id));
        }
        visit(node.children);
      }
    };
    const tree = this.index.getTree();
    visit(tree.roots);
    visit(tree.trash);
    return pageIds.sort();
  }

  /**
   * Writes the index's buffered updates and says where they ended up; `null` when there was
   * nothing to write.
   */
  flushIndex(): Promise<Carrier | null> {
    return this.flushAndLocate(this.openIndex());
  }

  /** As {@link flushIndex}, for a page that is open. */
  async flushPage(pageId: PageId): Promise<Carrier | null> {
    return this.flushAndLocate(await this.openPage(pageId));
  }

  /**
   * One sync, followed by what the app does after one: open documents read what arrived, and
   * documents of pages that turned out to be deleted are closed.
   */
  async sync(): Promise<SyncReport> {
    if (this.engine === null) {
      throw new Error(`${this.name} has no open session`);
    }
    try {
      return await this.engine.syncOnce({ deletedPageIds: this.index.listDeletedPageIds() });
    } finally {
      if (!this.crashSwitch.isCrashed) {
        await this.refresh();
      }
    }
  }

  /** Applies what has arrived in the directories of the open documents. */
  async refresh(): Promise<void> {
    await this.openIndex().binding.refresh();
    const deletedPageIds = new Set(this.index.listDeletedPageIds());
    for (const [pageId, open] of this.pages) {
      if (deletedPageIds.has(pageId)) {
        open.binding.destroy();
        open.document.destroy();
        this.pages.delete(pageId);
      } else {
        await open.binding.refresh();
      }
    }
  }

  /** Compacts the index (`null`) or a page on explicit request. */
  async compact(pageId: PageId | null): Promise<CompactionResult> {
    const open = pageId === null ? this.openIndex() : await this.openPage(pageId);
    await open.binding.refresh();
    return open.log.compact(open.document);
  }

  /** Deletes superseded segments of every open document whose grace period has passed. */
  async pruneSuperseded(): Promise<string[]> {
    const removedPaths = await this.openIndex().log.pruneSuperseded();
    for (const open of this.pages.values()) {
      removedPaths.push(...(await open.log.pruneSuperseded()));
    }
    return removedPaths;
  }

  /** Deletes the directories of pages the index says are deleted for good. */
  async purgeDeletedPages(): Promise<string[]> {
    const fileSystem = new CrashingFileSystem(this.files, this.crashSwitch);
    const journal = createCrashingJournal(this.journal, this.crashSwitch);
    const removedPaths = await purgeDeletedPages(
      fileSystem,
      this.index.listDeletedPageIds(),
      journal,
    );
    await this.refresh();
    return removedPaths;
  }

  /** The replica's files as they really are: path → size. */
  async listFiles(): Promise<StoreListing> {
    return new Map((await this.files.list('')).map((entry) => [entry.path, entry.size]));
  }

  /** The complete snapshots among the replica's files. */
  async listCompleteSnapshots(): Promise<CompleteSnapshot[]> {
    const catalog = new SnapshotCatalog(this.files);
    await catalog.refresh(await this.files.list(''));
    return catalog.completeSnapshots();
  }

  private openIndex(): OpenDocument<NotebookIndex> {
    if (this.indexDocument === null) {
      throw new Error(`${this.name} has no open session`);
    }
    return this.indexDocument;
  }

  private async openDocument<Document extends ReplicatedDocument>(
    document: Document,
    directory: string,
  ): Promise<OpenDocument<Document>> {
    const log = new DocumentLog(
      new CrashingFileSystem(this.files, this.crashSwitch),
      createCrashingJournal(this.journal, this.crashSwitch),
      directory,
      {
        segmentTargetBytes: this.options.segmentTargetBytes,
        supersededGraceMs: this.options.supersededGraceMs,
        now: this.options.now,
        scheduleTimeout: neverSchedule,
      },
    );
    const binding = await bindDocumentToLog(document, log);
    return { document, log, binding, directory };
  }

  private async flushAndLocate(open: OpenDocument<ReplicatedDocument>): Promise<Carrier | null> {
    const prefix = `${open.directory}/`;
    const sizesBefore = new Map(
      (await this.files.list(prefix)).map((entry) => [entry.path, entry.size]),
    );
    await open.log.flush();
    // Nothing else runs meanwhile, so the one file that grew is this session's segment.
    for (const entry of await this.files.list(prefix)) {
      if (entry.size > (sizesBefore.get(entry.path) ?? 0)) {
        return { path: entry.path, endOffset: entry.size };
      }
    }
    return null;
  }

  private forgetSession(): void {
    this.indexDocument = null;
    this.pages.clear();
    this.engine = null;
  }
}
