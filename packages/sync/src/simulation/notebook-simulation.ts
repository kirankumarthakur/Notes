import type { ElementId, NotebookIndex, PageDocument, PageId } from '@inkleaf/core';
import {
  createNotebookIndex,
  createPageDocument,
  strokeSamplesFromPoints,
  translationAffine,
} from '@inkleaf/core';
import type { ByteRange, FileEntry } from '@inkleaf/storage';
import {
  createNotebookManifest,
  DocumentLog,
  INDEX_DIRECTORY,
  MemoryFileSystem,
  MemoryReplicaJournal,
  pageDirectory,
  pageIdOfPath,
} from '@inkleaf/storage';
import type { SeededRandom } from '@inkleaf/storage/testing';
import { createSeededRandom } from '@inkleaf/storage/testing';
import { MemoryRemoteStore } from '../memory-remote-store';
import type { RemoteStore } from '../remote-store';
import { SyncFailedError } from '../sync-engine';
import type { RemoteCall, RemoteFault } from '../testing/faulty-remote-store';
import { FaultyRemoteStore } from '../testing/faulty-remote-store';
import { digestNotebookIndex, digestPageDocument } from './document-digest';
import type { StoreListing, TrackedOperation } from './durability-oracle';
import { DurabilityOracle } from './durability-oracle';
import type { JournalFate, ReplicaBackup } from './simulated-replica';
import { SimulatedReplica } from './simulated-replica';

export interface SimulationOptions {
  readonly seed: number;
  /** Default 3. */
  readonly replicaCount?: number;
  /** Random actions before the system is left to settle. Default 140. */
  readonly stepCount?: number;
  /** What may happen to the journal when a replica's files are rolled back. Default: all three. */
  readonly journalFates?: readonly JournalFate[];
  /** How many of the latest actions a failure message lists. Default 40. */
  readonly reportedActionCount?: number;
}

/** How often each kind of event happened in a run, so a test can tell the faults were real. */
export interface SimulationSummary {
  acknowledgedOperations: number;
  maybeLostOperations: number;
  completedSyncs: number;
  failedSyncs: number;
  droppedRequests: number;
  droppedResponses: number;
  duplicatedRequests: number;
  cutTransfers: number;
  compactions: number;
  crashes: number;
  crashesDuringCompaction: number;
  rollbacks: number;
  resurrections: number;
  permanentPageDeletions: number;
  editsOfDeletedPages: number;
  prunedSegments: number;
  /**
   * Documents that ended up holding updates nobody can apply, because a rollback destroyed the
   * only copy of the updates they build on while they themselves had already reached another
   * store.
   */
  strandedDocuments: number;
  finalPageCount: number;
}

/** The simulation found a violated property. The message names the seed that reproduces it. */
export class SimulationFailure extends Error {
  constructor(seed: number, detail: string, recentActions: readonly string[]) {
    super(
      `Simulation failed for seed ${seed}: ${detail}\n` +
        `Last actions:\n${recentActions.map((action) => `  ${action}`).join('\n')}`,
    );
    this.name = 'SimulationFailure';
  }
}

const STEP_MS = 60_000;
const SUPERSEDED_GRACE_MS = 6 * STEP_MS;
const SEGMENT_TARGET_BYTES = 700;
const CHUNK_BYTES = 180;
const MAX_SETTLING_ROUNDS = 12;
const MAX_BACKUPS_PER_REPLICA = 3;
const DEFAULT_REPORTED_ACTION_COUNT = 40;

/** Remembers the bytes of files removed from the remote, so that one can come back later. */
class RememberingRemoteStore implements RemoteStore {
  readonly removedFiles: { path: string; bytes: Uint8Array }[] = [];

  constructor(private readonly inner: MemoryRemoteStore) {}

  ensureNotebook(): Promise<void> {
    return this.inner.ensureNotebook();
  }

  list(): Promise<FileEntry[]> {
    return this.inner.list();
  }

  read(path: string, range?: ByteRange): Promise<Uint8Array | null> {
    return this.inner.read(path, range);
  }

  append(path: string, offset: number, bytes: Uint8Array): Promise<number> {
    return this.inner.append(path, offset, bytes);
  }

  writeWhole(path: string, bytes: Uint8Array): Promise<void> {
    return this.inner.writeWhole(path, bytes);
  }

  async remove(path: string): Promise<void> {
    const bytes = await this.inner.fileSystem.read(path);
    if (bytes !== null && bytes.length > 0) {
      this.removedFiles.push({ path, bytes });
    }
    await this.inner.remove(path);
  }
}

/**
 * Runs one seeded history of a notebook shared by several replicas and checks what the storage
 * format promises (high-level design §8, format specification §1):
 *
 * - while it runs, under every fault in the book, no acknowledged edit ever loses its last copy;
 * - once the faults stop and everybody has synced, every replica and the remote hold the same
 *   files and show the same documents, and every acknowledged edit shows in them — except edits
 *   to a page that was deleted for good, where delete wins, and edits that build on updates a
 *   rollback destroyed before they had left the replica (the simulation proves that this is
 *   what happened by putting the destroyed files back, see `verifyReplicatedState`).
 *
 * The faults: syncs in arbitrary order; requests dropped, answered into the void, delivered
 * twice, or cut mid-transfer; processes dying between (or in the middle of) any two writes,
 * including during compaction; a replica's files put back from an old copy, with its journal
 * restored, kept or lost; removed files reappearing on the remote; pages deleted for good while
 * other replicas still edit them.
 * @throws SimulationFailure
 */
export async function runSimulation(options: SimulationOptions): Promise<SimulationSummary> {
  const simulation = new NotebookSimulation(options);
  return simulation.run();
}

class NotebookSimulation {
  private readonly seed: number;
  private readonly random: SeededRandom;
  private readonly stepCount: number;
  private readonly journalFates: readonly JournalFate[];
  private readonly reportedActionCount: number;
  private readonly remoteFiles = new MemoryRemoteStore();
  private readonly rememberingRemote = new RememberingRemoteStore(this.remoteFiles);
  private readonly remote: FaultyRemoteStore;
  private readonly replicas: SimulatedReplica[] = [];
  private readonly backups = new Map<SimulatedReplica, ReplicaBackup[]>();
  private readonly oracle = new DurabilityOracle();
  /** The longest copy of every file a rolled-back replica held just before it was rolled back. */
  private readonly destroyedFiles = new Map<string, Uint8Array>();
  private readonly recentActions: string[] = [];
  private readonly summary: SimulationSummary = {
    acknowledgedOperations: 0,
    maybeLostOperations: 0,
    completedSyncs: 0,
    failedSyncs: 0,
    droppedRequests: 0,
    droppedResponses: 0,
    duplicatedRequests: 0,
    cutTransfers: 0,
    compactions: 0,
    crashes: 0,
    crashesDuringCompaction: 0,
    rollbacks: 0,
    resurrections: 0,
    permanentPageDeletions: 0,
    editsOfDeletedPages: 0,
    prunedSegments: 0,
    strandedDocuments: 0,
    finalPageCount: 0,
  };
  private nowMs = Date.UTC(2026, 11, 13);
  private areFaultsEnabled = false;
  private labelCounter = 0;

  constructor(options: SimulationOptions) {
    this.seed = options.seed;
    this.random = createSeededRandom(options.seed);
    this.stepCount = options.stepCount ?? 140;
    this.journalFates = options.journalFates ?? ['restored-with-files', 'kept', 'lost'];
    this.reportedActionCount = options.reportedActionCount ?? DEFAULT_REPORTED_ACTION_COUNT;
    this.remote = new FaultyRemoteStore(this.rememberingRemote, (call) => this.decideFault(call));
    for (let number = 0; number < (options.replicaCount ?? 3); number += 1) {
      this.replicas.push(
        new SimulatedReplica({
          name: `replica-${number}`,
          remote: this.remote,
          now: () => this.nowMs,
          segmentTargetBytes: SEGMENT_TARGET_BYTES,
          chunkBytes: CHUNK_BYTES,
          supersededGraceMs: SUPERSEDED_GRACE_MS,
        }),
      );
    }
  }

  async run(): Promise<SimulationSummary> {
    try {
      await this.setUp();
      this.areFaultsEnabled = true;
      for (let step = 0; step < this.stepCount; step += 1) {
        this.nowMs += STEP_MS;
        await this.runStep(step);
      }
      this.areFaultsEnabled = false;
      await this.settle();
      await this.verifySettledState();
    } catch (error) {
      if (error instanceof SimulationFailure) {
        throw error;
      }
      const detail = error instanceof Error ? (error.stack ?? error.message) : String(error);
      throw this.failure(`unexpected error: ${detail}`);
    } finally {
      for (const replica of this.replicas) {
        replica.crash();
      }
    }
    return this.summary;
  }

  /** One replica creates the notebook and a first page; everybody syncs once without faults. */
  private async setUp(): Promise<void> {
    const [creator] = this.replicas;
    if (creator === undefined) {
      throw new RangeError('A simulation needs at least one replica');
    }
    await createNotebookManifest(creator.fileSystem, { now: () => this.nowMs });
    for (const replica of this.replicas) {
      await replica.open();
    }
    await this.createPage(creator);
    for (const replica of this.replicas) {
      await replica.sync();
    }
  }

  private async runStep(step: number): Promise<void> {
    const replica = this.random.pick(this.replicas);
    const roll = this.random.next();
    let isRollback = false;
    try {
      if (roll < 0.34) {
        await this.editPage(replica);
      } else if (roll < 0.4) {
        await this.createPage(replica);
      } else if (roll < 0.46) {
        await this.editIndex(replica);
      } else if (roll < 0.5) {
        await this.deletePageForGood(replica);
      } else if (roll < 0.72) {
        await this.sync(replica);
      } else if (roll < 0.81) {
        await this.compact(replica);
      } else if (roll < 0.85) {
        await this.restartSession(replica);
      } else if (roll < 0.88) {
        this.takeBackup(replica);
      } else if (roll < 0.92) {
        isRollback = await this.rollBack(replica);
      } else if (roll < 0.95) {
        await this.prune(replica);
      } else if (roll < 0.97) {
        await this.purge(replica);
      } else {
        await this.resurrectRemoteFile();
      }
    } catch (error) {
      // Only a simulated crash may escape an action; the replica comes back in a new session.
      if (!replica.crashSwitch.isCrashed) {
        throw error;
      }
    }
    if (replica.crashSwitch.isCrashed) {
      this.summary.crashes += 1;
      this.log(`${replica.name} crashed and restarts`);
      replica.crash();
      await replica.open();
    } else {
      replica.crashSwitch.reset();
    }

    const listings = await this.listAllStores();
    if (isRollback) {
      this.oracle.forgetHolder(replica.name);
    }
    const storeNames = ['the remote', ...this.replicas.map((each) => each.name)];
    for (const [storeIndex, listing] of listings.entries()) {
      const storeName = storeNames[storeIndex] as string;
      const dropped = this.oracle.findOperationsDroppedBy(storeName, listing);
      if (dropped.length > 0) {
        throw this.failure(
          `after step ${step}, ${storeName} gave up its copy of ${dropped.length} acknowledged ` +
            `operation(s) without holding a replacement: ${describeOperations(dropped)}`,
        );
      }
    }
    if (isRollback) {
      this.summary.maybeLostOperations += this.oracle.demoteUnheldOperations(listings);
      return;
    }
    const lost = this.oracle.findLostOperations(listings);
    if (lost.length > 0) {
      throw this.failure(
        `after step ${step}, no store holds the bytes of ${lost.length} acknowledged ` +
          `operation(s): ${describeOperations(lost)}`,
      );
    }
  }

  // ── Actions ────────────────────────────────────────────────────────────────────────────────

  private async createPage(replica: SimulatedReplica): Promise<void> {
    const label = this.nextLabel(replica, 'create page');
    const pageId = replica.index.createPage(label);
    const carrier = await replica.flushIndex();
    if (carrier !== null) {
      this.oracle.acknowledge('create-page', pageId, null, carrier, label);
      this.summary.acknowledgedOperations += 1;
    }
    this.log(`${label} ${pageId}`);
  }

  /** Renames, trashes or restores a page: index traffic with no promise attached. */
  private async editIndex(replica: SimulatedReplica): Promise<void> {
    const pageIds = replica.listPageIds();
    if (pageIds.length === 0) {
      return;
    }
    const pageId = this.random.pick(pageIds);
    const roll = this.random.next();
    if (roll < 0.4) {
      replica.index.renameNode(pageId, `renamed ${this.labelCounter}`);
    } else if (roll < 0.75) {
      replica.index.trashNode(pageId);
    } else {
      replica.index.restoreNode(pageId);
    }
    await replica.flushIndex();
    this.log(`${replica.name} edits the index entry of ${pageId}`);
  }

  private async deletePageForGood(replica: SimulatedReplica): Promise<void> {
    const pageIds = replica.listPageIds();
    // Keep a few pages alive so that there is always something to edit.
    if (pageIds.length < 3) {
      return;
    }
    const pageId = this.random.pick(pageIds);
    const label = this.nextLabel(replica, 'delete page for good');
    this.oracle.noteTombstoneAttempt(pageId);
    replica.index.trashNode(pageId);
    replica.index.deleteNodePermanently(pageId);
    const carrier = await replica.flushIndex();
    if (carrier !== null) {
      this.oracle.acknowledge('tombstone-page', pageId, null, carrier, label);
      this.summary.acknowledgedOperations += 1;
      this.summary.permanentPageDeletions += 1;
    }
    await replica.refresh();
    this.log(`${label} ${pageId}`);
  }

  private async editPage(replica: SimulatedReplica): Promise<void> {
    const pageIds = replica.listPageIds();
    if (pageIds.length === 0) {
      return;
    }
    const pageId = this.random.pick(pageIds);
    const { document } = await replica.openPage(pageId);
    const elements = document.listElements();
    const roll = this.random.next();
    if (roll < 0.5 || elements.length === 0) {
      const label = this.nextLabel(replica, 'add element');
      const elementId = this.random.chance(0.7)
        ? this.addStroke(document)
        : this.addTextBlock(document, label);
      await this.acknowledgeElement('add-element', replica, pageId, elementId, label);
    } else if (roll < 0.75) {
      const label = this.nextLabel(replica, 'remove element');
      const elementId = this.random.pick(elements).id;
      this.oracle.noteRemovalAttempt(elementId);
      document.removeElements([elementId]);
      await this.acknowledgeElement('remove-element', replica, pageId, elementId, label);
    } else {
      // Changes to existing elements: traffic that concurrent removals must win against.
      const element = this.random.pick(elements);
      if (element.kind === 'text' && this.random.chance(0.5)) {
        document.setTextBlockMarkdown(element.id, `rewritten ${this.labelCounter} $x^2$`);
      } else {
        document.transformElements(
          [element.id],
          translationAffine(this.random.integer(40) - 20, this.random.integer(40) - 20),
        );
      }
      await replica.flushPage(pageId);
      this.log(`${replica.name} changes ${element.id} on ${pageId}`);
    }
    if (this.isDeletedSomewhere(pageId)) {
      this.summary.editsOfDeletedPages += 1;
    }
  }

  private addStroke(document: PageDocument): ElementId {
    const points = Array.from({ length: 2 + this.random.integer(6) }, (_, index) => ({
      x: this.random.integer(800) + index * 3,
      y: this.random.integer(1000),
      pressure: this.random.integer(1024) / 1023,
      timeMs: index * 8,
    }));
    return document.addStroke({
      style: { layer: 'over-text', brush: 'pen/1', color: '#1a1a1aff', width: 2 },
      samples: strokeSamplesFromPoints(points),
      input: 'pen',
      startedAt: this.nowMs,
    });
  }

  private addTextBlock(document: PageDocument, label: string): ElementId {
    return document.addTextBlock({
      x: this.random.integer(400),
      y: this.random.integer(800),
      width: 300,
      mathSyntax: 'latex',
      markdown: `# ${label}`,
    });
  }

  private async acknowledgeElement(
    kind: 'add-element' | 'remove-element',
    replica: SimulatedReplica,
    pageId: PageId,
    elementId: ElementId,
    label: string,
  ): Promise<void> {
    const carrier = await replica.flushPage(pageId);
    if (carrier !== null) {
      this.oracle.acknowledge(kind, pageId, elementId, carrier, label);
      this.summary.acknowledgedOperations += 1;
    }
    this.log(`${label} ${elementId} on ${pageId}`);
  }

  private async sync(replica: SimulatedReplica): Promise<void> {
    if (this.random.chance(0.1)) {
      replica.crashSwitch.arm(1 + this.random.integer(6), this.tornFraction());
    }
    try {
      const report = await replica.sync();
      this.summary.completedSyncs += 1;
      this.log(
        `${replica.name} syncs: ↑${report.uploadedBytes} ↓${report.downloadedBytes} ` +
          `-${report.removedLocalPaths.length}/${report.removedRemotePaths.length}`,
      );
    } catch (error) {
      if (!(error instanceof SyncFailedError)) {
        throw error;
      }
      this.summary.failedSyncs += 1;
      this.log(`${replica.name} syncs and fails: ${String(error.cause)}`);
    }
  }

  private async compact(replica: SimulatedReplica): Promise<void> {
    const pageIds = replica.listPageIds();
    const pageId =
      pageIds.length === 0 || this.random.chance(0.3) ? null : this.random.pick(pageIds);
    const isCrashArmed = this.random.chance(0.4);
    if (isCrashArmed) {
      replica.crashSwitch.arm(1 + this.random.integer(7), this.tornFraction());
    }
    try {
      const result = await replica.compact(pageId);
      if (result.status === 'compacted') {
        this.summary.compactions += 1;
      }
      this.log(
        `${replica.name} compacts ${pageId ?? 'the index'}: ` +
          (result.status === 'compacted' ? result.snapshotPath : result.reason),
      );
    } finally {
      if (replica.crashSwitch.isCrashed) {
        this.summary.crashesDuringCompaction += 1;
        this.log(`${replica.name} dies while compacting ${pageId ?? 'the index'}`);
      }
      // Whether it finished or died half-way: a snapshot that is complete on disk counts.
      this.oracle.noteSnapshots(await replica.listCompleteSnapshots(), await replica.listFiles());
    }
  }

  private async restartSession(replica: SimulatedReplica): Promise<void> {
    if (this.random.chance(0.5)) {
      await replica.closeCleanly();
      this.log(`${replica.name} closes and reopens`);
    } else {
      replica.crash();
      this.log(`${replica.name} is killed and reopens`);
    }
    await replica.open();
  }

  private takeBackup(replica: SimulatedReplica): void {
    const backups = this.backups.get(replica) ?? [];
    backups.push(replica.takeBackup());
    if (backups.length > MAX_BACKUPS_PER_REPLICA) {
      backups.shift();
    }
    this.backups.set(replica, backups);
    this.log(`${replica.name} is backed up`);
  }

  /** Puts a replica's files back from an earlier copy. False when it has no copy yet. */
  private async rollBack(replica: SimulatedReplica): Promise<boolean> {
    const backups = this.backups.get(replica) ?? [];
    if (backups.length === 0) {
      return false;
    }
    const journalFate = this.random.pick(this.journalFates);
    for (const entry of await replica.fileSystem.list('')) {
      const bytes = await replica.fileSystem.read(entry.path);
      if (bytes !== null && bytes.length > (this.destroyedFiles.get(entry.path)?.length ?? 0)) {
        this.destroyedFiles.set(entry.path, bytes);
      }
    }
    await replica.restore(this.random.pick(backups), journalFate);
    this.summary.rollbacks += 1;
    this.log(`${replica.name} is rolled back to a backup (journal ${journalFate})`);
    return true;
  }

  private async prune(replica: SimulatedReplica): Promise<void> {
    const removedPaths = await replica.pruneSuperseded();
    this.summary.prunedSegments += removedPaths.length;
    this.log(`${replica.name} prunes ${removedPaths.length} superseded segment(s)`);
  }

  private async purge(replica: SimulatedReplica): Promise<void> {
    const removedPaths = await replica.purgeDeletedPages();
    this.log(`${replica.name} purges ${removedPaths.length} file(s) of deleted pages`);
  }

  /** A file that was removed from the remote comes back, whole or in part. */
  private async resurrectRemoteFile(): Promise<void> {
    const { removedFiles } = this.rememberingRemote;
    if (removedFiles.length === 0) {
      return;
    }
    const file = this.random.pick(removedFiles);
    if ((await this.remoteFiles.fileSystem.read(file.path)) !== null) {
      return;
    }
    const length = this.random.chance(0.5)
      ? file.bytes.length
      : 1 + this.random.integer(file.bytes.length);
    await this.remoteFiles.fileSystem.append(file.path, file.bytes.slice(0, length));
    this.summary.resurrections += 1;
    this.log(`${file.path} reappears on the remote (${length} of ${file.bytes.length} bytes)`);
  }

  // ── Faults ─────────────────────────────────────────────────────────────────────────────────

  private decideFault(call: RemoteCall): RemoteFault | null {
    if (!this.areFaultsEnabled) {
      return null;
    }
    const roll = this.random.next();
    if (roll < 0.03) {
      this.summary.droppedRequests += 1;
      return { kind: 'drop-request' };
    }
    if (roll < 0.06) {
      this.summary.droppedResponses += 1;
      return { kind: 'drop-response' };
    }
    if (roll < 0.1) {
      this.summary.duplicatedRequests += 1;
      return { kind: 'duplicate' };
    }
    if (roll < 0.14 && call.method === 'append') {
      this.summary.cutTransfers += 1;
      return { kind: 'cut-short', keepFraction: this.random.next() };
    }
    return null;
  }

  /** How much of the write a process dies on still reaches the disk; mostly nothing. */
  private tornFraction(): number | null {
    return this.random.chance(0.5) ? this.random.next() : null;
  }

  // ── Settling and verification ──────────────────────────────────────────────────────────────

  /**
   * Faults are over. Every replica restarts, so that what it shows is what its files hold, and
   * then all of them sync in turns until a whole round finds nothing to do.
   */
  private async settle(): Promise<void> {
    for (const replica of this.replicas) {
      replica.crash();
      await replica.open();
    }
    for (let round = 0; round < MAX_SETTLING_ROUNDS; round += 1) {
      let isQuiet = true;
      for (const replica of this.replicas) {
        const report = await replica.sync();
        if (report.problems.length > 0) {
          throw this.failure(
            `${replica.name} could not sync ${report.problems.map((problem) => problem.path).join(', ')}`,
          );
        }
        isQuiet &&=
          report.uploadedBytes === 0 &&
          report.downloadedBytes === 0 &&
          report.removedLocalPaths.length === 0 &&
          report.removedRemotePaths.length === 0;
      }
      this.log(`settling round ${round}: ${isQuiet ? 'quiet' : 'still moving'}`);
      if (isQuiet) {
        return;
      }
    }
    throw this.failure(
      `the replicas were still exchanging data after ${MAX_SETTLING_ROUNDS} rounds`,
    );
  }

  private async verifySettledState(): Promise<void> {
    const [reference, ...others] = this.replicas;
    if (reference === undefined) {
      return;
    }

    // Same files everywhere: nothing is left half-transferred or half-deleted.
    const remoteListing = describeListing(await this.listRemote());
    for (const replica of this.replicas) {
      const listing = describeListing(await replica.listFiles());
      if (listing !== remoteListing) {
        throw this.failure(
          `${replica.name} and the remote hold different files:\n${listing}\n--- remote ---\n${remoteListing}`,
        );
      }
    }

    // Same documents everywhere, as shown and as replicated state; and the remote alone
    // reproduces them, so a new device would see the same notebook.
    const indexDigest = digestNotebookIndex(reference.index);
    // Pages are found by their files as well as through the index: a page whose index entry
    // went with a rollback may still have content that reached another store in time, and that
    // content must agree everywhere like any other.
    const pageIds = [
      ...new Set([...reference.listPageIds(), ...pageIdsOfListing(await reference.listFiles())]),
    ].sort();
    const referencePages = new Map<PageId, PageDocument>();
    for (const pageId of pageIds) {
      referencePages.set(pageId, (await reference.openPage(pageId)).document);
    }
    for (const replica of others) {
      if (digestNotebookIndex(replica.index) !== indexDigest) {
        throw this.failure(
          `${replica.name} shows a different notebook index than ${reference.name}`,
        );
      }
    }
    const isIndexStranded = await this.verifyReplicatedState(
      INDEX_DIRECTORY,
      'the index',
      [reference.index, ...others.map((replica) => replica.index)],
      createNotebookIndex,
    );
    const strandedPageIds = new Set<PageId>();
    for (const [pageId, referencePage] of referencePages) {
      const documents = [referencePage];
      for (const replica of others) {
        const { document } = await replica.openPage(pageId);
        if (digestPageDocument(document) !== digestPageDocument(referencePage)) {
          throw this.failure(
            `${replica.name} shows page ${pageId} differently than ${reference.name}`,
          );
        }
        documents.push(document);
      }
      const isStranded = await this.verifyReplicatedState(
        pageDirectory(pageId),
        `page ${pageId}`,
        documents,
        () => createPageDocument(pageId),
      );
      if (isStranded) {
        strandedPageIds.add(pageId);
      }
    }

    // No tombstoned page left any file behind.
    for (const pageId of reference.index.listDeletedPageIds()) {
      if (remoteListing.includes(`${pageDirectory(pageId)}/`)) {
        throw this.failure(`files of the deleted page ${pageId} are still stored`);
      }
    }

    const complaints = this.oracle.findMissingEffects(reference.index, referencePages, {
      isIndexStranded,
      strandedPageIds,
    });
    if (complaints.length > 0) {
      throw this.failure(
        `${complaints.length} acknowledged edit(s) are missing: ${complaints.slice(0, 8).join('; ')}`,
      );
    }
    this.summary.finalPageCount = pageIds.length;
  }

  /**
   * Checks that the replicas' copies of one document (the first is the reference) are the same
   * replicated state, and that the remote's files alone rebuild it.
   *
   * One outcome is tolerated instead, and reported by returning true: the document holds updates
   * that wait for others which no store has, and those others were in files that a rollback
   * destroyed. An edit that had only partly left its replica when the replica was put back is
   * lost with what it builds on; nothing can bring it back.
   */
  private async verifyReplicatedState(
    directory: string,
    description: string,
    documents: readonly (NotebookIndex | PageDocument)[],
    createEmptyDocument: () => NotebookIndex | PageDocument,
  ): Promise<boolean> {
    const [reference, ...others] = documents;
    if (reference === undefined) {
      return false;
    }
    if (documents.some((document) => document.hasPendingUpdates)) {
      if (!documents.every((document) => document.hasPendingUpdates)) {
        throw this.failure(`${description} waits for missing updates on some replicas only`);
      }
      if (!(await this.isCompleteWithDestroyedFiles(directory, createEmptyDocument))) {
        throw this.failure(`${description} waits for updates that no rollback destroyed`);
      }
      this.summary.strandedDocuments += 1;
      return true;
    }
    for (const other of others) {
      if (
        !reference.isEquivalentTo([other.encodeState()]) ||
        !other.isEquivalentTo([reference.encodeState()])
      ) {
        throw this.failure(`${description} is not the same replicated state on every replica`);
      }
    }
    const log = new DocumentLog(this.remoteFiles.fileSystem, new MemoryReplicaJournal(), directory);
    try {
      if (!reference.isEquivalentTo((await log.readAll()).flat())) {
        throw this.failure(`${description} loaded from the remote alone differs from the replicas`);
      }
    } finally {
      log.destroy();
    }
    return false;
  }

  /**
   * True when the settled files of `directory`, together with everything rollbacks destroyed,
   * make a document in which no update waits for another.
   */
  private async isCompleteWithDestroyedFiles(
    directory: string,
    createEmptyDocument: () => NotebookIndex | PageDocument,
  ): Promise<boolean> {
    const prefix = `${directory}/`;
    const longestCopies = new Map<string, Uint8Array>();
    for (const entry of await this.remoteFiles.fileSystem.list(prefix)) {
      const bytes = await this.remoteFiles.fileSystem.read(entry.path);
      if (bytes !== null) {
        longestCopies.set(entry.path, bytes);
      }
    }
    for (const [path, bytes] of this.destroyedFiles) {
      if (path.startsWith(prefix) && bytes.length > (longestCopies.get(path)?.length ?? 0)) {
        longestCopies.set(path, bytes);
      }
    }
    const everything = new MemoryFileSystem();
    for (const [path, bytes] of longestCopies) {
      await everything.append(path, bytes);
    }
    const log = new DocumentLog(everything, new MemoryReplicaJournal(), directory);
    const document = createEmptyDocument();
    try {
      document.applyUpdateBatches(await log.readAll());
      return !document.hasPendingUpdates;
    } finally {
      log.destroy();
      document.destroy();
    }
  }

  // ── Bookkeeping ────────────────────────────────────────────────────────────────────────────

  private isDeletedSomewhere(pageId: PageId): boolean {
    return this.replicas.some(
      (replica) =>
        !replica.crashSwitch.isCrashed && replica.index.listDeletedPageIds().includes(pageId),
    );
  }

  private async listRemote(): Promise<StoreListing> {
    const entries = await this.remoteFiles.fileSystem.list('');
    return new Map(entries.map((entry) => [entry.path, entry.size]));
  }

  private async listAllStores(): Promise<StoreListing[]> {
    return [
      await this.listRemote(),
      ...(await Promise.all(this.replicas.map((replica) => replica.listFiles()))),
    ];
  }

  private nextLabel(replica: SimulatedReplica, action: string): string {
    this.labelCounter += 1;
    return `#${this.labelCounter} ${replica.name}: ${action}`;
  }

  private log(action: string): void {
    this.recentActions.push(action);
    if (this.recentActions.length > this.reportedActionCount) {
      this.recentActions.shift();
    }
  }

  private failure(detail: string): SimulationFailure {
    return new SimulationFailure(this.seed, detail, this.recentActions);
  }
}

function describeOperations(operations: readonly TrackedOperation[]): string {
  return operations
    .slice(0, 5)
    .map(
      (operation) =>
        `${operation.label} [${operation.carriers
          .map((carrier) => `${carrier.path}@${carrier.endOffset}`)
          .join(', ')}]`,
    )
    .join('; ');
}

function pageIdsOfListing(listing: StoreListing): PageId[] {
  const pageIds: PageId[] = [];
  for (const path of listing.keys()) {
    const pageId = pageIdOfPath(path);
    if (pageId !== null) {
      pageIds.push(pageId);
    }
  }
  return pageIds;
}

function describeListing(listing: StoreListing): string {
  return [...listing]
    .map(([path, size]) => `${path} ${size}`)
    .sort()
    .join('\n');
}
