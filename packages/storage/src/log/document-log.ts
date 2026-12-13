import type { ReplicaId, Unsubscribe, UpdateBatch } from '@inkleaf/core';
import { createRandomToken } from '@inkleaf/core';
import { concatBytes } from '../file-system/file-system-paths';
import type { NotebookFileSystem } from '../file-system/notebook-file-system';
import { NotebookStorageError } from '../file-system/notebook-file-system';
import { storageFailureReason } from '../file-system/storage-error-mapping';
import type { JournalSegment, ReplicaJournal } from '../journal/replica-journal';
import type { SegmentKind } from '../layout';
import {
  directoryOfPath,
  fileNameOfPath,
  formatSegmentFileName,
  isDocumentDirectory,
  parseSegmentFileName,
  SEGMENT_NONCE_LENGTH,
} from '../layout';
import type { SegmentProblem } from './segment-codec';
import {
  encodeSealRecord,
  encodeSegmentHeader,
  encodeSupersedesRecord,
  encodeUpdateRecord,
  MAX_RECORD_PAYLOAD_BYTES,
} from './segment-codec';
import { SegmentDirectoryReader } from './segment-directory-reader';
import { SupersessionScanner } from './supersession-scanner';

const DEFAULT_SEGMENT_TARGET_BYTES = 128 * 1024;
const DEFAULT_FLUSH_DELAY_MS = 400;
const DEFAULT_SUPERSEDED_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_RETRY_BASE_DELAY_MS = 1_000;
const DEFAULT_RETRY_MAX_DELAY_MS = 30_000;
const DEFAULT_COMPACTION_SEGMENT_THRESHOLD = 16;
const DEFAULT_COMPACTION_UPDATE_THRESHOLD = 2_000;

/** Cancels a timeout that has not fired yet. */
export type CancelTimeout = () => void;

export interface DocumentLogOptions {
  /** A segment that has reached this size after a flush is sealed. Default 128 KiB. */
  readonly segmentTargetBytes?: number;
  /** How long updates are buffered before they are written. Default 400 ms. */
  readonly flushDelayMs?: number;
  /** How long this replica keeps segments it has superseded. Default 7 days. */
  readonly supersededGraceMs?: number;
  /** Delay before the first retry of a failed flush; doubles per failure. Default 1 s. */
  readonly retryBaseDelayMs?: number;
  /** Upper bound of the retry delay. Default 30 s. */
  readonly retryMaxDelayMs?: number;
  /** `isCompactionDue` is true above this many closed segments of this replica. Default 16. */
  readonly compactionSegmentThreshold?: number;
  /** `isCompactionDue` is true above this many `UPDATE` records in them. Default 2 000. */
  readonly compactionUpdateThreshold?: number;
  /**
   * Folds the updates buffered for one flush into a single update, so that a flush writes one
   * `UPDATE` record. The log does not know the update encoding; without this it writes one
   * record per buffered update, in a single append.
   */
  readonly mergeUpdates?: (updates: readonly Uint8Array[]) => Uint8Array;
  /** Epoch milliseconds. Injectable for tests; defaults to `Date.now`. */
  readonly now?: () => number;
  /** Injectable for tests; defaults to `setTimeout`. */
  readonly scheduleTimeout?: (callback: () => void, delayMs: number) => CancelTimeout;
}

/**
 * Whether what the document produced is on disk.
 *
 * - `saved`: every appended update has been written.
 * - `pending`: updates are buffered and a flush is scheduled or running.
 * - `failed`: the last flush failed; the updates are still buffered and a retry is scheduled.
 */
export type LogStatus =
  | { readonly state: 'saved' }
  | { readonly state: 'pending' }
  | { readonly state: 'failed'; readonly error: NotebookStorageError };

/** What compaction needs from a document. `ReplicatedDocument` satisfies it. */
export interface CompactableDocument {
  /** True while updates are held waiting for dependencies that have not arrived. */
  readonly hasPendingUpdates: boolean;
  /**
   * The current state restricted to what the authors of `updates` wrote, without deleted
   * content, plus everything that has been deleted.
   */
  encodeStateAuthoredIn(updates: readonly Uint8Array[]): Uint8Array;
  /** True when a fresh document built from exactly `updates` would equal this one. */
  isEquivalentTo(updates: readonly Uint8Array[]): boolean;
}

/**
 * Why a compaction wrote nothing.
 *
 * - `read-only`: the document needs a newer Inkleaf; it must not be compacted.
 * - `nothing-to-compact`: this replica has no closed segments worth replacing.
 * - `pending-updates`: the document is waiting for updates it depends on.
 * - `corrupt-segment`: one of this replica's segments is damaged; replacing it could lose data.
 * - `not-equivalent`: the replacement would not reproduce the document. Usually the document
 *   has not yet applied everything on disk (call `readNew` first), or is being edited.
 * - `snapshot-too-large`: the replacement does not fit in one record.
 */
export type CompactionSkipReason =
  | 'read-only'
  | 'nothing-to-compact'
  | 'pending-updates'
  | 'corrupt-segment'
  | 'not-equivalent'
  | 'snapshot-too-large';

export type CompactionResult =
  | {
      readonly status: 'compacted';
      readonly snapshotPath: string;
      /** The segments the snapshot supersedes. They are still on disk. */
      readonly supersededPaths: readonly string[];
    }
  | { readonly status: 'skipped'; readonly reason: CompactionSkipReason };

/** A segment of the document that could not be read to its end. */
export interface SegmentProblemReport {
  readonly path: string;
  readonly problem: SegmentProblem;
}

/** The document needs a newer version of Inkleaf, so this one must not write to it. */
export class ReadOnlyDocumentError extends Error {
  constructor(readonly directory: string) {
    super(`The document in ${directory} needs a newer version of Inkleaf and is read-only`);
    this.name = 'ReadOnlyDocumentError';
  }
}

interface ActiveSegment {
  readonly path: string;
  /** Bytes known to be in the file. 0 until the header has been written. */
  size: number;
  /** An append failed, so the file may hold more than `size` bytes. */
  isSizeUncertain: boolean;
}

/**
 * The document log of one open document: every segment in its directory, from every replica,
 * plus this session's own segment for what the document produces here.
 *
 * Reading is tolerant and incremental; writing is buffered, append-only, and never touches a
 * file this instance did not create. One instance is one session: construct a new one each time
 * the document is opened, after `ReplicaJournal.closeOpenSegments()` has run for the notebook.
 *
 * See docs/architecture/02-storage-format.md §3 and §5, and 03-low-level-design.md §2.4.
 */
export class DocumentLog {
  private readonly segmentTargetBytes: number;
  private readonly flushDelayMs: number;
  private readonly supersededGraceMs: number;
  private readonly retryBaseDelayMs: number;
  private readonly retryMaxDelayMs: number;
  private readonly compactionSegmentThreshold: number;
  private readonly compactionUpdateThreshold: number;
  private readonly mergeUpdates: ((updates: readonly Uint8Array[]) => Uint8Array) | undefined;
  private readonly now: () => number;
  private readonly scheduleTimeout: (callback: () => void, delayMs: number) => CancelTimeout;

  private readonly reader: SegmentDirectoryReader;
  private readonly supersessionScanner: SupersessionScanner;
  private readonly statusListeners = new Set<(status: LogStatus) => void>();

  private currentStatus: LogStatus = { state: 'saved' };
  /** Updates not yet known to be on disk, oldest first. */
  private buffer: Uint8Array[] = [];
  private activeSegment: ActiveSegment | null = null;
  /** The highest segment number this replica is known to have used here; `null` until looked up. */
  private lastSegmentNumber: number | null = null;
  private cancelFlushTimer: CancelTimeout | null = null;
  private failedFlushCount = 0;
  /** Serialises everything that writes: flushes, sealing, and compaction's critical section. */
  private writeQueue: Promise<void> = Promise.resolve();
  private readQueue: Promise<void> = Promise.resolve();
  private isClosing = false;
  private isClosed = false;

  constructor(
    private readonly fileSystem: NotebookFileSystem,
    private readonly journal: ReplicaJournal,
    /** The document's directory: `index` or `pages/<pageId>`. */
    readonly directory: string,
    options: DocumentLogOptions = {},
  ) {
    if (!isDocumentDirectory(directory)) {
      throw new RangeError(`Not a document directory: ${JSON.stringify(directory)}`);
    }
    this.segmentTargetBytes = options.segmentTargetBytes ?? DEFAULT_SEGMENT_TARGET_BYTES;
    this.flushDelayMs = options.flushDelayMs ?? DEFAULT_FLUSH_DELAY_MS;
    this.supersededGraceMs = options.supersededGraceMs ?? DEFAULT_SUPERSEDED_GRACE_MS;
    this.retryBaseDelayMs = options.retryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
    this.retryMaxDelayMs = options.retryMaxDelayMs ?? DEFAULT_RETRY_MAX_DELAY_MS;
    this.compactionSegmentThreshold =
      options.compactionSegmentThreshold ?? DEFAULT_COMPACTION_SEGMENT_THRESHOLD;
    this.compactionUpdateThreshold =
      options.compactionUpdateThreshold ?? DEFAULT_COMPACTION_UPDATE_THRESHOLD;
    this.mergeUpdates = options.mergeUpdates;
    this.now = options.now ?? Date.now;
    this.scheduleTimeout = options.scheduleTimeout ?? scheduleWithSetTimeout;
    this.reader = new SegmentDirectoryReader(fileSystem, directory);
    this.supersessionScanner = new SupersessionScanner(fileSystem);
  }

  /** Whether everything appended so far is on disk. */
  get status(): LogStatus {
    return this.currentStatus;
  }

  /** Subscribes to changes of {@link status}. */
  onStatusChange(listener: (status: LogStatus) => void): Unsubscribe {
    this.statusListeners.add(listener);
    return () => {
      this.statusListeners.delete(listener);
    };
  }

  /**
   * True once a read has found a segment whose header version or `REQUIRES` record this reader
   * does not support. The document then shows what could be read and must not be edited:
   * `append` throws, and `compact` and `pruneSuperseded` do nothing. Changes only during
   * `readAll` and `readNew`.
   *
   * Updates buffered at the moment this becomes true are not written: `status` stays `pending`
   * and `flush` rejects with {@link ReadOnlyDocumentError}.
   */
  get isReadOnly(): boolean {
    return this.reader.isReadOnly;
  }

  /** Segments that could not be read to their end, as of the last read. */
  get segmentProblems(): SegmentProblemReport[] {
    return this.reader
      .segments()
      .flatMap((segment) =>
        segment.problem === null || segment.isSuperseded
          ? []
          : [{ path: segment.path, problem: segment.problem }],
      );
  }

  /**
   * Reads the whole document: one batch per segment that is not superseded, ordered by
   * (replica id, segment number). An empty or missing directory is a valid, empty document.
   */
  readAll(): Promise<UpdateBatch[]> {
    return this.enqueueRead(async () => {
      this.reader.reset();
      return this.readBatches();
    });
  }

  /**
   * Reads what has arrived since the last read: lists the directory and fetches only bytes past
   * the offsets already consumed. Updates this session wrote itself are not returned.
   */
  readNew(): Promise<UpdateBatch[]> {
    return this.enqueueRead(() => this.readBatches());
  }

  /**
   * Buffers an update the document produced and schedules a flush. The caller must not modify
   * `update` afterwards.
   * @throws ReadOnlyDocumentError when the document is read-only
   * @throws RangeError when the update is too large for one record
   */
  append(update: Uint8Array): void {
    this.assertOpen();
    if (this.isReadOnly) {
      throw new ReadOnlyDocumentError(this.directory);
    }
    if (update.length > MAX_RECORD_PAYLOAD_BYTES) {
      throw new RangeError(`An update of ${update.length} bytes exceeds the format's record limit`);
    }
    this.buffer.push(update);
    if (this.currentStatus.state === 'saved') {
      this.setStatus({ state: 'pending' });
    }
    // While a flush has failed, its retry timer is the one that is running.
    this.scheduleFlush(this.flushDelayMs);
  }

  /**
   * Writes the buffered updates now. Resolves once they are on disk; rejects with the
   * {@link NotebookStorageError} if the write fails, in which case the updates stay buffered,
   * `status` becomes `failed`, and the log retries by itself with capped back-off.
   */
  flush(): Promise<void> {
    this.assertOpen();
    this.clearFlushTimer();
    return this.enqueueWrite(() => this.writeBufferedUpdates());
  }

  /**
   * True when this replica has accumulated enough closed, sealed segments, or enough `UPDATE`
   * records in them, for compaction to be worthwhile (format §5). Based on what the last read
   * saw.
   */
  async isCompactionDue(): Promise<boolean> {
    if (this.isReadOnly) {
      return false;
    }
    const statusByPath = new Map(this.reader.segments().map((segment) => [segment.path, segment]));
    let segmentCount = 0;
    let updateCount = 0;
    for (const entry of await this.journal.listSegments(this.directory)) {
      const segment = statusByPath.get(entry.path);
      const isSuperseded = entry.supersededAtMs !== null || segment?.isSuperseded === true;
      // Segments without `SEAL` are never compacted (see `planCompaction`), so they do not count.
      if (entry.isClosed && segment !== undefined && !isSuperseded && segment.isComplete) {
        segmentCount += 1;
        updateCount += segment.updateCount;
      }
    }
    return (
      segmentCount > this.compactionSegmentThreshold || updateCount > this.compactionUpdateThreshold
    );
  }

  /**
   * Replaces this replica's closed segments that end in `SEAL` with one snapshot segment that
   * names them (format §5). Nothing is deleted: the old segments stay until
   * {@link pruneSuperseded} removes them after the grace period. A segment whose session ended
   * without sealing it is left as it is, for good: it cannot be told from a shorter copy of a
   * file that is longer elsewhere.
   *
   * `document` must be the live document this log persists, with everything `readNew` returned
   * already applied. Take the notebook's compaction lock first when several tabs may run.
   * @throws NotebookStorageError when storage fails; nothing is lost and it can be retried
   */
  async compact(document: CompactableDocument): Promise<CompactionResult> {
    this.assertOpen();
    if (this.isReadOnly) {
      return { status: 'skipped', reason: 'read-only' };
    }
    await this.flush();
    const plan = await this.enqueueWrite(async () => {
      await this.sealActiveSegment();
      // Still inside the write queue: no flush can move updates from the buffer to disk between
      // the scan and the equivalence check, so "on disk outside S, or buffered" is exact.
      return this.planCompaction(document);
    });
    if (plan.status === 'skipped') {
      return plan;
    }

    const supersededFileNames = plan.supersededPaths.map(fileNameOfPath);
    let snapshotBytes: Uint8Array;
    try {
      snapshotBytes = concatBytes([
        encodeSegmentHeader(),
        encodeSupersedesRecord(supersededFileNames),
        encodeUpdateRecord(plan.replacement),
        encodeSealRecord(),
      ]);
    } catch (error) {
      if (error instanceof RangeError) {
        return { status: 'skipped', reason: 'snapshot-too-large' };
      }
      throw error;
    }

    const snapshotPath = await this.createSegment('snapshot');
    try {
      await this.fileSystem.append(snapshotPath, snapshotBytes, { expectedSize: 0 });
    } catch (error) {
      // Whatever part of it reached the disk is an incomplete snapshot: it supersedes nothing.
      await this.journal.markSegmentClosed(snapshotPath).catch(() => undefined);
      throw asStorageError(error, `write the snapshot ${snapshotPath}`);
    }
    this.reader.noteAppended(snapshotPath, 0, snapshotBytes);
    try {
      await this.journal.markSegmentClosed(snapshotPath);
      await this.journal.markSegmentsSuperseded(plan.supersededPaths, this.now());
    } catch (error) {
      // The snapshot is complete, so the compaction happened; the journal catches up the next
      // time compaction or pruning reconciles it with the directory.
      throw asStorageError(error, `journal the snapshot ${snapshotPath}`);
    }
    return { status: 'compacted', snapshotPath, supersededPaths: plan.supersededPaths };
  }

  /**
   * Deletes segments this replica superseded more than the grace period ago, provided the
   * complete snapshot that names them is present. Returns the deleted paths.
   * @throws NotebookStorageError when storage fails; it can be retried
   */
  async pruneSuperseded(): Promise<string[]> {
    this.assertOpen();
    if (this.isReadOnly) {
      return [];
    }
    try {
      const entries = await this.fileSystem.list(`${this.directory}/`);
      this.supersessionScanner.forgetExcept(entries);
      const supersededPaths = await this.supersessionScanner.findSupersededPaths(entries);
      const listedPaths = new Set(entries.map((entry) => entry.path));
      const journalled = await this.reconcileJournal(supersededPaths);

      const now = this.now();
      const removedPaths: string[] = [];
      const forgottenPaths: string[] = [];
      for (const entry of journalled) {
        if (entry.supersededAtMs === null) {
          continue;
        }
        if (!listedPaths.has(entry.path)) {
          // Already deleted, here or by a sync that held the complete snapshot.
          forgottenPaths.push(entry.path);
        } else if (
          supersededPaths.has(entry.path) &&
          now - entry.supersededAtMs >= this.supersededGraceMs
        ) {
          await this.fileSystem.remove(entry.path);
          removedPaths.push(entry.path);
          forgottenPaths.push(entry.path);
        }
      }
      await this.journal.forgetSegments(forgottenPaths);
      return removedPaths;
    } catch (error) {
      throw asStorageError(error, `prune superseded segments in ${this.directory}`);
    }
  }

  /**
   * Flushes, seals this session's segment and stops timers. Rejects, leaving the log open, if
   * the buffered updates cannot be written; call it again, or `destroy()` to give them up.
   */
  async close(): Promise<void> {
    if (this.isClosed) {
      return;
    }
    this.isClosing = true;
    try {
      if (this.isReadOnly) {
        // Nothing may be written to this document; the buffered updates cannot be kept.
        this.buffer = [];
      }
      this.clearFlushTimer();
      await this.enqueueWrite(async () => {
        await this.writeBufferedUpdates();
        await this.sealActiveSegment();
      });
    } catch (error) {
      this.isClosing = false;
      throw error;
    }
    this.destroy();
  }

  /** Stops timers and drops listeners and buffered updates without writing anything. */
  destroy(): void {
    this.isClosed = true;
    this.clearFlushTimer();
    this.statusListeners.clear();
    this.buffer = [];
  }

  private assertOpen(): void {
    if (this.isClosed || this.isClosing) {
      throw new Error(`The document log of ${this.directory} is closed`);
    }
  }

  private setStatus(status: LogStatus): void {
    const previous = this.currentStatus;
    const isUnchanged =
      previous.state === status.state &&
      (previous.state !== 'failed' ||
        (status.state === 'failed' && previous.error === status.error));
    if (isUnchanged) {
      return;
    }
    this.currentStatus = status;
    for (const listener of [...this.statusListeners]) {
      listener(status);
    }
  }

  private enqueueWrite<Result>(operation: () => Promise<Result>): Promise<Result> {
    const result = this.writeQueue.then(operation);
    this.writeQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private enqueueRead<Result>(operation: () => Promise<Result>): Promise<Result> {
    const result = this.readQueue.then(operation);
    this.readQueue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private async readBatches(): Promise<UpdateBatch[]> {
    try {
      return (await this.reader.read()).map((segment) => segment.updates);
    } catch (error) {
      throw asStorageError(error, `read the document log in ${this.directory}`);
    }
  }

  private scheduleFlush(delayMs: number): void {
    if (this.cancelFlushTimer !== null || this.isClosed) {
      return;
    }
    this.cancelFlushTimer = this.scheduleTimeout(() => {
      this.cancelFlushTimer = null;
      // A failure is reported through `status` and retried; there is nobody to reject to.
      this.enqueueWrite(() => this.writeBufferedUpdates()).catch(() => undefined);
    }, delayMs);
  }

  private clearFlushTimer(): void {
    this.cancelFlushTimer?.();
    this.cancelFlushTimer = null;
  }

  /** One flush. Runs only inside the write queue. */
  private async writeBufferedUpdates(): Promise<void> {
    if (this.buffer.length === 0 || this.isClosed) {
      return;
    }
    if (this.isReadOnly) {
      throw new ReadOnlyDocumentError(this.directory);
    }
    // Updates appended while the write is in flight stay behind for the next flush.
    const flushedCount = this.buffer.length;
    const records = concatBytes(
      this.updatesForOneFlush(this.buffer.slice(0, flushedCount)).map(encodeUpdateRecord),
    );
    try {
      await this.appendToActiveSegment(records);
    } catch (error) {
      const storageError = asStorageError(error, `save changes to ${this.directory}`);
      this.setStatus({ state: 'failed', error: storageError });
      const delayMs = Math.min(
        this.retryBaseDelayMs * 2 ** this.failedFlushCount,
        this.retryMaxDelayMs,
      );
      this.failedFlushCount += 1;
      this.clearFlushTimer();
      this.scheduleFlush(delayMs);
      throw storageError;
    }
    this.buffer.splice(0, flushedCount);
    this.failedFlushCount = 0;
    if (this.activeSegment !== null && this.activeSegment.size >= this.segmentTargetBytes) {
      await this.sealActiveSegment();
    }
    if (this.isClosed) {
      return;
    }
    if (this.buffer.length === 0) {
      this.setStatus({ state: 'saved' });
    } else {
      this.setStatus({ state: 'pending' });
      this.scheduleFlush(this.flushDelayMs);
    }
  }

  private updatesForOneFlush(updates: Uint8Array[]): Uint8Array[] {
    if (this.mergeUpdates === undefined || updates.length < 2) {
      return updates;
    }
    try {
      const merged = this.mergeUpdates(updates);
      return merged.length <= MAX_RECORD_PAYLOAD_BYTES ? [merged] : updates;
    } catch {
      // Merging is an optimisation; unmerged records hold the same content.
      return updates;
    }
  }

  /**
   * Appends whole records to this session's segment, creating it (journal first, then the file
   * with its header) on the first write.
   */
  private async appendToActiveSegment(records: Uint8Array): Promise<void> {
    await this.abandonActiveSegmentIfTorn();
    const segment = (this.activeSegment ??= {
      path: await this.createSegment('log'),
      size: 0,
      isSizeUncertain: false,
    });
    const bytes = segment.size === 0 ? concatBytes([encodeSegmentHeader(), records]) : records;
    const offset = segment.size;
    try {
      // Compare-and-append: if the file is not exactly what this session wrote, write nothing.
      segment.size = await this.fileSystem.append(segment.path, bytes, { expectedSize: offset });
    } catch (error) {
      segment.isSizeUncertain = true;
      throw error;
    }
    this.reader.noteAppended(segment.path, offset, bytes);
  }

  /**
   * After a failed append the file may end in part of a record. Valid records must never follow
   * a torn one, so unless the file is provably still what was written before the failure, the
   * segment is given up and the next write starts a new one.
   */
  private async abandonActiveSegmentIfTorn(): Promise<void> {
    const segment = this.activeSegment;
    if (segment === null || !segment.isSizeUncertain) {
      return;
    }
    const entries = await this.fileSystem.list(segment.path);
    const actualSize = entries.find((entry) => entry.path === segment.path)?.size ?? 0;
    if (actualSize === segment.size) {
      segment.isSizeUncertain = false;
      return;
    }
    this.activeSegment = null;
    // If this fails the entry stays open until the notebook is next opened, which only delays
    // the segment's compaction.
    await this.journal.markSegmentClosed(segment.path).catch(() => undefined);
  }

  /**
   * Ends this session's segment: appends `SEAL` and closes it in the journal. A later write
   * opens a new segment. Runs only inside the write queue.
   */
  private async sealActiveSegment(): Promise<void> {
    const segment = this.activeSegment;
    if (segment === null) {
      return;
    }
    // Whatever happens below, this session never appends to the file again.
    this.activeSegment = null;
    if (segment.size > 0 && !segment.isSizeUncertain) {
      const seal = encodeSealRecord();
      try {
        await this.fileSystem.append(segment.path, seal, { expectedSize: segment.size });
        this.reader.noteAppended(segment.path, segment.size, seal);
      } catch {
        // A segment without SEAL is valid; it reads like one whose session ended abruptly.
      }
    }
    // As above: a failure here only delays compaction until the notebook is next opened.
    await this.journal.markSegmentClosed(segment.path).catch(() => undefined);
  }

  /** Journals a new segment of this replica and returns its path. The file does not exist yet. */
  private async createSegment(kind: SegmentKind): Promise<string> {
    const replicaId = await this.journal.getReplicaId();
    const lastOnDisk = await this.findLastSegmentNumber(replicaId);
    // Read again after the await: a flush and a compaction may be creating segments at once.
    const segmentNumber = Math.max(lastOnDisk, this.lastSegmentNumber ?? 0) + 1;
    this.lastSegmentNumber = segmentNumber;
    const fileName = formatSegmentFileName({
      replicaId,
      segmentNumber,
      nonce: createRandomToken(SEGMENT_NONCE_LENGTH),
      kind,
    });
    const path = `${this.directory}/${fileName}`;
    await this.journal.recordSegmentCreated({
      path,
      createdAtMs: this.now(),
      isClosed: false,
      supersededAtMs: null,
    });
    return path;
  }

  /**
   * The highest number among this replica's segments here, from the directory and the journal
   * together: either can be missing entries the other has. Numbers only order a replica's files;
   * the nonce is what makes a path unique.
   */
  private async findLastSegmentNumber(replicaId: ReplicaId): Promise<number> {
    if (this.lastSegmentNumber !== null) {
      return this.lastSegmentNumber;
    }
    const [entries, journalled] = await Promise.all([
      this.fileSystem.list(`${this.directory}/`),
      this.journal.listSegments(this.directory),
    ]);
    let lastNumber = 0;
    for (const { path } of [...entries, ...journalled]) {
      const name =
        directoryOfPath(path) === this.directory
          ? parseSegmentFileName(fileNameOfPath(path))
          : null;
      if (name !== null && name.replicaId === replicaId) {
        lastNumber = Math.max(lastNumber, name.segmentNumber);
      }
    }
    return lastNumber;
  }

  /**
   * Format §5, steps 2 to 4: choose the segments to replace, encode their replacement and verify
   * it. Runs inside the write queue, after the active segment has been sealed.
   */
  private async planCompaction(document: CompactableDocument): Promise<
    | {
        readonly status: 'planned';
        readonly supersededPaths: string[];
        readonly replacement: Uint8Array;
      }
    | { readonly status: 'skipped'; readonly reason: CompactionSkipReason }
  > {
    // A scan of its own, from the first byte: compaction must not depend on what this session
    // happens to have read so far.
    const scan = new SegmentDirectoryReader(this.fileSystem, this.directory);
    let segmentUpdates;
    let journalled;
    try {
      segmentUpdates = await scan.read();
      if (scan.isReadOnly) {
        return { status: 'skipped', reason: 'read-only' };
      }
      const supersededOnDisk = new Set(
        scan.segments().flatMap((segment) => (segment.isSuperseded ? [segment.path] : [])),
      );
      journalled = await this.reconcileJournal(supersededOnDisk);
    } catch (error) {
      throw asStorageError(error, `scan ${this.directory} for compaction`);
    }

    // This replica's closed segments, by its own journal, that are present and not already
    // superseded on disk.
    const statusByPath = new Map(scan.segments().map((segment) => [segment.path, segment]));
    const candidates = journalled.flatMap((entry) => {
      const segment = statusByPath.get(entry.path);
      return entry.isClosed && segment !== undefined && !segment.isSuperseded ? [segment] : [];
    });
    if (candidates.some((segment) => segment.problem?.kind === 'corruption')) {
      return { status: 'skipped', reason: 'corrupt-segment' };
    }
    // S: of those, only the ones that end in `SEAL`. A snapshot hides every copy of what it
    // names, and a file without `SEAL` may be longer in another store than it is here: this
    // folder may have been restored from a copy taken while the segment was still being
    // written. Only a sealed file is provably the whole file.
    const chosen = candidates.filter((segment) => segment.isComplete);
    const isLoneSnapshot = chosen.length === 1 && chosen[0]?.name.kind === 'snapshot';
    if (chosen.length === 0 || isLoneSnapshot) {
      return { status: 'skipped', reason: 'nothing-to-compact' };
    }

    // From here to the end there is no `await`: the document cannot change in between.
    if (document.hasPendingUpdates) {
      return { status: 'skipped', reason: 'pending-updates' };
    }
    const chosenPaths = new Set(chosen.map((segment) => segment.path));
    const updatesToReplace: Uint8Array[] = [];
    const updatesToKeep: Uint8Array[] = [];
    for (const segment of segmentUpdates) {
      (chosenPaths.has(segment.path) ? updatesToReplace : updatesToKeep).push(...segment.updates);
    }
    const replacement = document.encodeStateAuthoredIn(updatesToReplace);
    // The buffer holds what the document has produced that is not on disk yet; it will be
    // written to a segment outside S.
    if (!document.isEquivalentTo([replacement, ...updatesToKeep, ...this.buffer])) {
      return { status: 'skipped', reason: 'not-equivalent' };
    }
    return { status: 'planned', supersededPaths: [...chosenPaths], replacement };
  }

  /**
   * Brings the journal in line with the directory: a segment of this replica that a complete
   * snapshot supersedes, but that the journal does not mark so (a crash came between writing
   * the snapshot and journalling it), is marked now. Its grace period starts now. Returns the
   * journal's entries for the directory afterwards.
   */
  private async reconcileJournal(supersededPaths: ReadonlySet<string>): Promise<JournalSegment[]> {
    const journalled = await this.journal.listSegments(this.directory);
    const unmarkedPaths = journalled
      .filter((entry) => entry.supersededAtMs === null && supersededPaths.has(entry.path))
      .map((entry) => entry.path);
    if (unmarkedPaths.length === 0) {
      return journalled;
    }
    await this.journal.markSegmentsSuperseded(unmarkedPaths, this.now());
    return this.journal.listSegments(this.directory);
  }
}

function scheduleWithSetTimeout(callback: () => void, delayMs: number): CancelTimeout {
  const handle = setTimeout(callback, delayMs);
  return () => clearTimeout(handle);
}

/**
 * What the log reports failures as. A storage error passes through; anything else a port threw
 * (including a size mismatch on the log's own file) is wrapped as `unavailable`-or-better, with
 * the original as its cause.
 */
function asStorageError(error: unknown, action: string): NotebookStorageError {
  if (error instanceof NotebookStorageError) {
    return error;
  }
  const detail = error instanceof Error ? error.message : String(error);
  return new NotebookStorageError(storageFailureReason(error), `Could not ${action}: ${detail}`, {
    cause: error,
  });
}
