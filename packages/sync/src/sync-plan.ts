import type { FileEntry } from '@inkleaf/storage';
import { classifyPath, directoryOfPath, pageIdOfPath } from '@inkleaf/storage';

/**
 * One thing a sync has to do. Offsets are byte positions in the file: a transfer moves the bytes
 * `[fromOffset, toOffset)` to the side that lacks them, appended at exactly `fromOffset`.
 */
export type SyncStep =
  | {
      readonly kind: 'download';
      readonly path: string;
      readonly fromOffset: number;
      readonly toOffset: number;
      readonly isSnapshot: boolean;
    }
  | {
      readonly kind: 'upload';
      readonly path: string;
      readonly fromOffset: number;
      readonly toOffset: number;
      readonly isSnapshot: boolean;
    }
  | {
      readonly kind: 'copy-whole';
      readonly path: string;
      readonly direction: 'to-local' | 'to-remote';
      readonly sizeBytes: number;
    }
  | { readonly kind: 'remove-local'; readonly path: string }
  | { readonly kind: 'remove-remote'; readonly path: string };

/**
 * A snapshot segment known to end in a valid `SEAL`. Its bytes are the same in every store, so
 * a store whose copy is `sizeBytes` long holds the complete snapshot.
 */
export interface CompleteSnapshot {
  readonly path: string;
  readonly sizeBytes: number;
  /** Notebook-relative paths of the segments it names; all in the snapshot's own directory. */
  readonly supersededPaths: readonly string[];
}

export interface SyncPlanInput {
  readonly localEntries: readonly FileEntry[];
  readonly remoteEntries: readonly FileEntry[];
  /** Every snapshot known to be complete, wherever it was learnt. */
  readonly completeSnapshots: readonly CompleteSnapshot[];
  /** Pages deleted for good, from the notebook index. */
  readonly deletedPageIds: Iterable<string>;
}

/**
 * Decides what a sync between two stores of one notebook has to do (format specification §7).
 * Pure, and the only place that policy lives:
 *
 * - anything under a tombstoned page's directory is removed from both sides, never transferred;
 * - a segment named by a complete snapshot that a side holds is removed from that side, and is
 *   not transferred in either direction as soon as either side holds that snapshot;
 * - any other segment shorter or missing on one side gets the missing tail from the other;
 * - the manifest or an asset present on one side only is copied whole;
 * - equal sizes, and files the format does not define, need nothing.
 *
 * Neither side is special: there is no notion of who owns a file. The steps are returned in the
 * order they must run — snapshot downloads, other downloads, snapshot uploads, other uploads,
 * whole-file copies, removals — and by path within each group. Removing a superseded segment
 * from a side is only ever planned once that side's listing shows the complete snapshot, so a
 * caller that plans again after its transfers never removes ahead of the replacement.
 */
export function planSync(input: SyncPlanInput): SyncStep[] {
  const localSizes = sizesByPath(input.localEntries);
  const remoteSizes = sizesByPath(input.remoteEntries);
  const deletedPageIds = new Set(input.deletedPageIds);
  const supersededLocally = supersededPathsOn(localSizes, input.completeSnapshots);
  const supersededRemotely = supersededPathsOn(remoteSizes, input.completeSnapshots);

  const steps: SyncStep[] = [];
  for (const path of new Set([...localSizes.keys(), ...remoteSizes.keys()])) {
    const localSize = localSizes.get(path);
    const remoteSize = remoteSizes.get(path);
    const pageId = pageIdOfPath(path);
    const isTombstoned = pageId !== null && deletedPageIds.has(pageId);
    if (isTombstoned || supersededLocally.has(path) || supersededRemotely.has(path)) {
      if (localSize !== undefined && (isTombstoned || supersededLocally.has(path))) {
        steps.push({ kind: 'remove-local', path });
      }
      if (remoteSize !== undefined && (isTombstoned || supersededRemotely.has(path))) {
        steps.push({ kind: 'remove-remote', path });
      }
      continue;
    }

    const classified = classifyPath(path);
    if (classified.kind === 'segment') {
      const isSnapshot = classified.name.kind === 'snapshot';
      const fromLocal = localSize ?? 0;
      const fromRemote = remoteSize ?? 0;
      if (fromLocal > fromRemote) {
        steps.push({
          kind: 'upload',
          path,
          fromOffset: fromRemote,
          toOffset: fromLocal,
          isSnapshot,
        });
      } else if (fromRemote > fromLocal) {
        steps.push({
          kind: 'download',
          path,
          fromOffset: fromLocal,
          toOffset: fromRemote,
          isSnapshot,
        });
      }
    } else if (classified.kind === 'asset' || classified.kind === 'manifest') {
      // Present on both sides means published whole on both; there is nothing to compare.
      if (localSize !== undefined && remoteSize === undefined) {
        steps.push({ kind: 'copy-whole', path, direction: 'to-remote', sizeBytes: localSize });
      } else if (remoteSize !== undefined && localSize === undefined) {
        steps.push({ kind: 'copy-whole', path, direction: 'to-local', sizeBytes: remoteSize });
      }
    }
  }
  return steps.sort(compareSteps);
}

/**
 * The position of a step's group in the execution order: every step of a lower stage runs before
 * any step of a higher one.
 */
export function syncStepStage(step: SyncStep): number {
  switch (step.kind) {
    case 'download':
      return step.isSnapshot ? 0 : 1;
    case 'upload':
      return step.isSnapshot ? 2 : 3;
    case 'copy-whole':
      return 4;
    case 'remove-local':
    case 'remove-remote':
      return 5;
  }
}

/** Bytes a step moves between the stores; 0 for a removal. */
export function syncStepBytes(step: SyncStep): number {
  switch (step.kind) {
    case 'download':
    case 'upload':
      return step.toOffset - step.fromOffset;
    case 'copy-whole':
      return step.sizeBytes;
    case 'remove-local':
    case 'remove-remote':
      return 0;
  }
}

function sizesByPath(entries: readonly FileEntry[]): Map<string, number> {
  return new Map(entries.map((entry) => [entry.path, entry.size]));
}

/** The paths superseded in a store: those named by complete snapshots the store holds whole. */
function supersededPathsOn(
  sizes: ReadonlyMap<string, number>,
  completeSnapshots: readonly CompleteSnapshot[],
): Set<string> {
  const superseded = new Set<string>();
  for (const snapshot of completeSnapshots) {
    if (sizes.get(snapshot.path) !== snapshot.sizeBytes) {
      continue;
    }
    const directory = directoryOfPath(snapshot.path);
    for (const path of snapshot.supersededPaths) {
      // A snapshot speaks only for its own directory, and never about itself.
      if (path !== snapshot.path && directoryOfPath(path) === directory) {
        superseded.add(path);
      }
    }
  }
  return superseded;
}

function compareSteps(left: SyncStep, right: SyncStep): number {
  return (
    syncStepStage(left) - syncStepStage(right) ||
    compareStrings(left.path, right.path) ||
    compareStrings(left.kind, right.kind)
  );
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
