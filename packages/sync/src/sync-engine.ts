import type { PageId } from '@inkleaf/core';
import type { FileEntry, NotebookFileSystem } from '@inkleaf/storage';
import {
  classifyPath,
  directoryOfPath,
  fileNameOfPath,
  isAssetContent,
  parseNotebookManifest,
  parseSegmentFileName,
  SizeMismatchError,
  UnsupportedNotebookError,
} from '@inkleaf/storage';
import type { RemoteStore } from './remote-store';
import {
  OffsetMismatchError,
  RemoteNotebookMissingError,
  RemoteRejectedError,
} from './remote-store';
import { SnapshotCatalog } from './snapshot-catalog';
import type { SyncStep } from './sync-plan';
import { planSync, syncStepBytes, syncStepStage } from './sync-plan';

const DEFAULT_CHUNK_BYTES = 1024 * 1024;
const DEFAULT_CONCURRENCY = 4;
/**
 * How often one step may be planned for one path within a sync. A step is planned again when
 * the other side turned out to be a different length than listed; another writer racing this
 * sync could keep that up forever, so after this many tries the path waits for the next sync.
 */
const MAX_ATTEMPTS_PER_STEP = 3;
const REMOVAL_STAGE = 5;
/** Suffix of the hidden local file an incoming asset or manifest is collected in. */
const DOWNLOAD_SUFFIX = '.download.tmp';

export interface SyncEngineOptions {
  readonly local: NotebookFileSystem;
  readonly remote: RemoteStore;
  /** Largest range moved by one request. Default 1 MiB. */
  readonly chunkBytes?: number;
  /** How many files are transferred at once. Default 4. */
  readonly concurrency?: number;
  /** Called as bytes move and steps finish. Must not throw. */
  readonly onProgress?: (progress: SyncProgress) => void;
}

export interface SyncOnceOptions {
  /**
   * Pages deleted for good (`NotebookIndex.listDeletedPageIds()`): their directories are removed
   * from both sides and never transferred. Pass only tombstones that are already on disk in the
   * local index, so that a directory never disappears remotely before the tombstone can follow.
   */
  readonly deletedPageIds?: Iterable<PageId>;
  /** Stops the sync between two requests. What was transferred stays; the next sync resumes. */
  readonly signal?: AbortSignal;
}

export interface SyncProgress {
  /** File content moved so far in this sync, in both directions. */
  readonly transferredBytes: number;
  /** `transferredBytes` plus what is still planned. Grows if a later plan finds more to do. */
  readonly totalBytes: number;
}

/**
 * Why a path was left as it is by a sync.
 *
 * - `contended`: the other side kept changing length under this sync; the next sync retries.
 * - `rejected`: the remote refused the request for this path.
 * - `invalid-content`: an asset does not match its hash, or a manifest is not one. Not copied.
 */
export type SyncProblemReason = 'contended' | 'rejected' | 'invalid-content';

export interface SyncProblem {
  readonly path: string;
  readonly reason: SyncProblemReason;
  readonly message: string;
}

/** What one sync did. */
export interface SyncReport {
  /** File content sent to the remote. */
  readonly uploadedBytes: number;
  /** File content fetched from the remote. */
  readonly downloadedBytes: number;
  /**
   * Local directories in which a file grew, appeared or was removed: `index`, `pages/<pageId>`,
   * `assets/<aa>`, or `''` for the notebook root. Open documents there should `readNew()`.
   */
  readonly changedDirectories: readonly string[];
  readonly removedLocalPaths: readonly string[];
  readonly removedRemotePaths: readonly string[];
  /** Paths this sync could not bring level. While there are any, nothing is removed. */
  readonly problems: readonly SyncProblem[];
}

/**
 * A sync stopped before it finished: the remote was unreachable or refused the token, local
 * storage failed, or the caller aborted. `cause` is the original error. Everything transferred
 * up to that point is kept on both sides, and `report` says what changed locally.
 */
export class SyncFailedError extends Error {
  constructor(
    readonly report: SyncReport,
    cause: unknown,
  ) {
    super(`Sync stopped: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'SyncFailedError';
  }
}

/** What one sync accumulates while it runs. */
interface SyncRun {
  /** The listings, kept up to date with what the sync itself did or was told. */
  readonly localSizes: Map<string, number>;
  readonly remoteSizes: Map<string, number>;
  readonly deletedPageIds: ReadonlySet<string>;
  readonly signal: AbortSignal | undefined;
  readonly attempts: Map<string, number>;
  readonly problems: Map<string, SyncProblem>;
  /** Lanes in which a path has a problem: nothing more of them moves in this sync. */
  readonly blockedLanes: Set<string>;
  readonly changedDirectories: Set<string>;
  readonly removedLocalPaths: string[];
  readonly removedRemotePaths: string[];
  uploadedBytes: number;
  downloadedBytes: number;
  /** Bytes the current plan still has to move, counted down as they do. */
  remainingPlannedBytes: number;
}

/**
 * Reconciles a notebook's files between a local file system and a remote store, moving only
 * the bytes one side lacks (format specification §7, low-level design §3).
 *
 * The engine keeps no state that matters: what it caches (what each snapshot supersedes) is
 * re-derived from the files. Several engines — two tabs, two devices — may sync the same
 * notebook at once, because every append on either side states the offset it applies at.
 */
export class SyncEngine {
  private readonly local: NotebookFileSystem;
  private readonly remote: RemoteStore;
  private readonly chunkBytes: number;
  private readonly concurrency: number;
  private readonly onProgress: ((progress: SyncProgress) => void) | undefined;
  private readonly catalog: SnapshotCatalog;
  private isNotebookEnsured = false;
  private queue: Promise<unknown> = Promise.resolve();

  /** @throws RangeError when `chunkBytes` or `concurrency` is not a positive integer */
  constructor(options: SyncEngineOptions) {
    this.local = options.local;
    this.remote = options.remote;
    this.chunkBytes = positiveInteger(options.chunkBytes ?? DEFAULT_CHUNK_BYTES, 'chunkBytes');
    this.concurrency = positiveInteger(options.concurrency ?? DEFAULT_CONCURRENCY, 'concurrency');
    this.onProgress = options.onProgress;
    this.catalog = new SnapshotCatalog(options.local);
  }

  /**
   * Runs one sync: lists both sides, plans, and carries the plan out — downloads (snapshots
   * first, so that what they supersede is never fetched), uploads of snapshots, other uploads,
   * whole-file copies, removals. After each group the plan is made again from what the transfers
   * reported, which is how a path whose length was not as listed is retried from its real
   * length, and why a superseded file is removed from a side only once its snapshot is there.
   *
   * Within a group, transfers run side by side up to the configured concurrency, except that
   * one writer's segments of one document travel in the order they were written: an interrupted
   * sync does not leave a later segment in a store without the earlier one it builds on.
   *
   * A sync with nothing to do costs one listing of each side. Calls on one engine run one after
   * another.
   * @throws SyncFailedError when the sync could not finish; its `cause` says why
   */
  syncOnce(options: SyncOnceOptions = {}): Promise<SyncReport> {
    const result = this.queue.then(() => this.runSync(options));
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async runSync(options: SyncOnceOptions): Promise<SyncReport> {
    const run: SyncRun = {
      localSizes: new Map(),
      remoteSizes: new Map(),
      deletedPageIds: new Set<string>(options.deletedPageIds ?? []),
      signal: options.signal,
      attempts: new Map(),
      problems: new Map(),
      blockedLanes: new Set(),
      changedDirectories: new Set(),
      removedLocalPaths: [],
      removedRemotePaths: [],
      uploadedBytes: 0,
      downloadedBytes: 0,
      remainingPlannedBytes: 0,
    };
    try {
      run.signal?.throwIfAborted();
      const [localEntries, remoteEntries] = await Promise.all([
        this.local.list(''),
        this.listRemote(),
      ]);
      fillSizes(run.localSizes, localEntries);
      fillSizes(run.remoteSizes, remoteEntries);
      await this.reconcile(run);
      this.catalog.forgetExcept(new Set([...run.localSizes.keys(), ...run.remoteSizes.keys()]));
    } catch (error) {
      throw new SyncFailedError(reportOf(run), error);
    }
    return reportOf(run);
  }

  private async listRemote(): Promise<FileEntry[]> {
    if (!this.isNotebookEnsured) {
      await this.remote.ensureNotebook();
      this.isNotebookEnsured = true;
    }
    try {
      return await this.remote.list();
    } catch (error) {
      if (!(error instanceof RemoteNotebookMissingError)) {
        throw error;
      }
      // Deleted on the server since this engine last looked.
      await this.remote.ensureNotebook();
      return this.remote.list();
    }
  }

  /** Plans and executes, one group of steps at a time, until a plan has nothing left to do. */
  private async reconcile(run: SyncRun): Promise<void> {
    for (;;) {
      run.signal?.throwIfAborted();
      await this.catalog.refresh(entriesOf(run.localSizes));
      const plan = planSync({
        localEntries: entriesOf(run.localSizes),
        remoteEntries: entriesOf(run.remoteSizes),
        completeSnapshots: this.catalog.completeSnapshots(),
        deletedPageIds: run.deletedPageIds,
      }).filter(
        (step) => !run.problems.has(step.path) && !run.blockedLanes.has(laneKeyOf(step)),
      );
      const firstStep = plan[0];
      if (firstStep === undefined) {
        return;
      }
      const stage = syncStepStage(firstStep);
      // Removals assume everything before them arrived. If something did not, they wait.
      if (stage === REMOVAL_STAGE && run.problems.size > 0) {
        return;
      }
      run.remainingPlannedBytes = plan.reduce((total, step) => total + syncStepBytes(step), 0);
      this.reportProgress(run);

      const lanes = lanesOf(plan.filter((step) => syncStepStage(step) === stage));
      await runConcurrently(lanes, this.concurrency, (lane) => this.executeLane(run, lane));
    }
  }

  /**
   * Carries out the steps of one lane in order, and stops at the first that did not arrive in
   * full: what is left is planned again from what the transfer reported, and a path with a
   * problem holds back the rest of its lane until the next sync.
   */
  private async executeLane(run: SyncRun, lane: Lane): Promise<void> {
    for (const step of lane.steps) {
      if (this.claimAttempt(run, step)) {
        await this.executeStep(run, step);
      }
      if (run.problems.has(step.path)) {
        run.blockedLanes.add(lane.key);
        return;
      }
      if (!hasArrived(run, step)) {
        return;
      }
    }
  }

  /** Counts a try at `step`; false, with a problem recorded, once it has had too many. */
  private claimAttempt(run: SyncRun, step: SyncStep): boolean {
    const key = `${step.kind} ${step.path}`;
    const attempt = (run.attempts.get(key) ?? 0) + 1;
    run.attempts.set(key, attempt);
    if (attempt > MAX_ATTEMPTS_PER_STEP) {
      run.problems.set(step.path, {
        path: step.path,
        reason: 'contended',
        message: `${step.path} kept changing length on the other side`,
      });
      return false;
    }
    return true;
  }

  private async executeStep(run: SyncRun, step: SyncStep): Promise<void> {
    run.signal?.throwIfAborted();
    try {
      switch (step.kind) {
        case 'upload':
          await this.upload(run, step.path, step.fromOffset, step.toOffset);
          break;
        case 'download':
          await this.download(run, step.path, step.fromOffset, step.toOffset);
          break;
        case 'copy-whole':
          if (step.direction === 'to-remote') {
            await this.copyWholeToRemote(run, step.path);
          } else {
            await this.copyWholeToLocal(run, step.path, step.sizeBytes);
          }
          break;
        case 'remove-local':
          await this.local.remove(step.path);
          run.localSizes.delete(step.path);
          run.removedLocalPaths.push(step.path);
          run.changedDirectories.add(directoryOfPath(step.path));
          break;
        case 'remove-remote':
          await this.remote.remove(step.path);
          run.remoteSizes.delete(step.path);
          run.removedRemotePaths.push(step.path);
          break;
      }
    } catch (error) {
      // A refusal concerns this path only; anything else ends the sync.
      if (!(error instanceof RemoteRejectedError) || error instanceof RemoteNotebookMissingError) {
        throw error;
      }
      run.problems.set(step.path, { path: step.path, reason: 'rejected', message: error.message });
    }
    this.reportProgress(run);
  }

  /** Sends local bytes `[fromOffset, toOffset)` of a segment, each chunk at its exact offset. */
  private async upload(
    run: SyncRun,
    path: string,
    fromOffset: number,
    toOffset: number,
  ): Promise<void> {
    let offset = fromOffset;
    while (offset < toOffset) {
      run.signal?.throwIfAborted();
      const length = Math.min(this.chunkBytes, toOffset - offset);
      const bytes = await this.local.read(path, { offset, length });
      if (bytes === null || bytes.length === 0) {
        // Gone, or shorter than listed: the next plan works from what is really there.
        setSize(run.localSizes, path, bytes === null ? null : offset);
        return;
      }
      let sizeAfter: number;
      try {
        sizeAfter = await this.remote.append(path, offset, bytes);
      } catch (error) {
        if (error instanceof OffsetMismatchError) {
          run.remoteSizes.set(path, error.actualSize);
          return;
        }
        throw error;
      }
      this.countTransferred(run, 'uploadedBytes', bytes.length);
      run.remoteSizes.set(path, sizeAfter);
      if (sizeAfter !== offset + bytes.length) {
        return;
      }
      offset = sizeAfter;
    }
  }

  /** Fetches remote bytes `[fromOffset, toOffset)` of a segment and appends them locally. */
  private async download(
    run: SyncRun,
    path: string,
    fromOffset: number,
    toOffset: number,
  ): Promise<void> {
    let offset = fromOffset;
    while (offset < toOffset) {
      run.signal?.throwIfAborted();
      const length = Math.min(this.chunkBytes, toOffset - offset);
      const received = await this.remote.read(path, { offset, length });
      if (received === null || received.length === 0) {
        setSize(run.remoteSizes, path, received === null ? null : offset);
        return;
      }
      const bytes = received.length > length ? received.subarray(0, length) : received;
      let sizeAfter: number;
      try {
        sizeAfter = await this.local.append(path, bytes, { expectedSize: offset });
      } catch (error) {
        if (error instanceof SizeMismatchError) {
          run.localSizes.set(path, error.actualSize);
          return;
        }
        throw error;
      }
      this.countTransferred(run, 'downloadedBytes', bytes.length);
      run.localSizes.set(path, sizeAfter);
      run.changedDirectories.add(directoryOfPath(path));
      if (sizeAfter !== offset + bytes.length) {
        return;
      }
      offset = sizeAfter;
    }
  }

  private async copyWholeToRemote(run: SyncRun, path: string): Promise<void> {
    const bytes = await this.local.read(path);
    if (bytes === null) {
      run.localSizes.delete(path);
      return;
    }
    if (!(await isPublishable(path, bytes))) {
      run.problems.set(path, invalidContent(path, 'local'));
      return;
    }
    await this.remote.writeWhole(path, bytes);
    this.countTransferred(run, 'uploadedBytes', bytes.length);
    run.remoteSizes.set(path, bytes.length);
  }

  /**
   * Fetches an asset or the manifest. The bytes are collected under a hidden temporary name, so
   * that the real path only ever holds the whole, verified file, and an interrupted download
   * resumes where it stopped.
   */
  private async copyWholeToLocal(run: SyncRun, path: string, sizeBytes: number): Promise<void> {
    const temporaryPath = `${path}${DOWNLOAD_SUFFIX}`;
    let collected = (await this.local.read(temporaryPath)) ?? new Uint8Array(0);
    if (collected.length > sizeBytes) {
      await this.local.remove(temporaryPath);
      collected = new Uint8Array(0);
    }
    let offset = collected.length;
    while (offset < sizeBytes) {
      run.signal?.throwIfAborted();
      const length = Math.min(this.chunkBytes, sizeBytes - offset);
      const received = await this.remote.read(path, { offset, length });
      if (received === null || received.length === 0) {
        setSize(run.remoteSizes, path, received === null ? null : offset);
        if (received !== null) {
          // Listed longer than it is: not a file that was published whole.
          run.problems.set(path, invalidContent(path, 'remote'));
        }
        await this.local.remove(temporaryPath);
        return;
      }
      const bytes = received.length > length ? received.subarray(0, length) : received;
      try {
        offset = await this.local.append(temporaryPath, bytes, { expectedSize: offset });
      } catch (error) {
        if (error instanceof SizeMismatchError) {
          // Another session is collecting the same file; the next plan sees how far it got.
          return;
        }
        throw error;
      }
      this.countTransferred(run, 'downloadedBytes', bytes.length);
    }
    const whole = await this.local.read(temporaryPath);
    if (whole === null) {
      // The other session finished and tidied up; a later listing shows its result.
      return;
    }
    if (whole.length !== sizeBytes || !(await isPublishable(path, whole))) {
      await this.local.remove(temporaryPath);
      run.problems.set(path, invalidContent(path, 'remote'));
      return;
    }
    await this.local.writeAtomic(path, whole);
    await this.local.remove(temporaryPath);
    run.localSizes.set(path, whole.length);
    run.changedDirectories.add(directoryOfPath(path));
  }

  private countTransferred(
    run: SyncRun,
    counter: 'uploadedBytes' | 'downloadedBytes',
    byteCount: number,
  ): void {
    run[counter] += byteCount;
    run.remainingPlannedBytes = Math.max(0, run.remainingPlannedBytes - byteCount);
    this.reportProgress(run);
  }

  private reportProgress(run: SyncRun): void {
    const transferredBytes = run.uploadedBytes + run.downloadedBytes;
    this.onProgress?.({
      transferredBytes,
      totalBytes: transferredBytes + run.remainingPlannedBytes,
    });
  }
}

/** True when `bytes` may be published at `path`: an asset matching its hash, or a manifest. */
async function isPublishable(path: string, bytes: Uint8Array): Promise<boolean> {
  const classified = classifyPath(path);
  if (classified.kind === 'asset') {
    return isAssetContent(classified.hash, bytes);
  }
  try {
    parseNotebookManifest(bytes);
    return true;
  } catch (error) {
    // A manifest this version must refuse to open is still a manifest, and is copied faithfully.
    return error instanceof UnsupportedNotebookError && error.reason !== 'malformed';
  }
}

function invalidContent(path: string, side: 'local' | 'remote'): SyncProblem {
  return {
    path,
    reason: 'invalid-content',
    message: `The ${side} copy of ${path} is not the file its name promises`,
  };
}

/**
 * Steps that must happen one after another. One writer's segments of one document form a lane
 * per direction, in the order they were written; every other step is a lane of its own.
 */
interface Lane {
  readonly key: string;
  readonly steps: readonly SyncStep[];
}

/**
 * The lane of a step. Updates in a writer's later segment build on those in its earlier ones,
 * so a store that held the later segment without the whole of the earlier one would hold
 * updates nobody can apply — for good, should the sender be lost before finishing. Moving a
 * writer's segments in order keeps what a store holds of them a prefix of what the writer
 * wrote, at every moment of a transfer.
 *
 * Snapshots travel a stage ahead of log segments and are not ordered against them. A snapshot
 * may build on a log segment it does not supersede as much as the other way round, so no order
 * between the two is always right; the window in which it matters is one interrupted sync wide.
 */
function laneKeyOf(step: SyncStep): string {
  if (step.kind === 'upload' || step.kind === 'download') {
    const name = parseSegmentFileName(fileNameOfPath(step.path));
    if (name !== null) {
      return `${step.kind} ${directoryOfPath(step.path)}/${name.replicaId}`;
    }
  }
  return `${step.kind} ${step.path}`;
}

/** Groups the steps of one stage into lanes, each in segment order; lanes keep plan order. */
function lanesOf(steps: readonly SyncStep[]): Lane[] {
  const stepsByLane = new Map<string, SyncStep[]>();
  for (const step of steps) {
    const key = laneKeyOf(step);
    const lane = stepsByLane.get(key);
    if (lane === undefined) {
      stepsByLane.set(key, [step]);
    } else {
      lane.push(step);
    }
  }
  return [...stepsByLane].map(([key, laneSteps]) => ({
    key,
    steps: laneSteps.sort(
      (first, second) => segmentNumberOf(first.path) - segmentNumberOf(second.path),
    ),
  }));
}

function segmentNumberOf(path: string): number {
  return parseSegmentFileName(fileNameOfPath(path))?.segmentNumber ?? 0;
}

/** Whether the bytes a transfer step was to deliver are all on the receiving side. */
function hasArrived(run: SyncRun, step: SyncStep): boolean {
  switch (step.kind) {
    case 'upload':
      return (run.remoteSizes.get(step.path) ?? 0) >= step.toOffset;
    case 'download':
      return (run.localSizes.get(step.path) ?? 0) >= step.toOffset;
    default:
      return true;
  }
}

function reportOf(run: SyncRun): SyncReport {
  return {
    uploadedBytes: run.uploadedBytes,
    downloadedBytes: run.downloadedBytes,
    changedDirectories: [...run.changedDirectories].sort(),
    removedLocalPaths: [...run.removedLocalPaths].sort(),
    removedRemotePaths: [...run.removedRemotePaths].sort(),
    problems: [...run.problems.values()].sort((left, right) => (left.path < right.path ? -1 : 1)),
  };
}

function fillSizes(sizes: Map<string, number>, entries: readonly FileEntry[]): void {
  for (const entry of entries) {
    sizes.set(entry.path, entry.size);
  }
}

function entriesOf(sizes: ReadonlyMap<string, number>): FileEntry[] {
  return [...sizes].map(([path, size]) => ({ path, size }));
}

/** Records a file's real size, or that it is gone (`null`). */
function setSize(sizes: Map<string, number>, path: string, size: number | null): void {
  if (size === null) {
    sizes.delete(path);
  } else {
    sizes.set(path, size);
  }
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${value}`);
  }
  return value;
}

/**
 * Runs `run` for every item, at most `limit` at a time. After a failure no further item is
 * started; the first failure is rethrown once the ones in flight have settled.
 */
async function runConcurrently<Item>(
  items: readonly Item[],
  limit: number,
  run: (item: Item) => Promise<void>,
): Promise<void> {
  let nextIndex = 0;
  let failure: { readonly error: unknown } | null = null;
  const worker = async (): Promise<void> => {
    while (failure === null) {
      const item = items[nextIndex];
      nextIndex += 1;
      if (item === undefined) {
        return;
      }
      try {
        await run(item);
      } catch (error) {
        failure ??= { error };
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  if (failure !== null) {
    throw (failure as { readonly error: unknown }).error;
  }
}
