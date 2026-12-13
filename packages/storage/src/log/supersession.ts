import type { SegmentDecoderState, SegmentRecord } from './segment-codec';
import {
  decodeSupersedesPayload,
  RECORD_TYPE_SUPERSEDES,
  RECORD_TYPE_UPDATE,
} from './segment-codec';

/*
 * Which segments are superseded by which complete snapshots (format specification §5).
 *
 * The rules, in one place for the document log and for sync:
 *  - only a snapshot segment can supersede, and only through `SUPERSEDES` records that come
 *    before its first `UPDATE`;
 *  - it supersedes nothing until it is complete, i.e. it ends in a valid `SEAL`;
 *  - it can name only segment files in its own directory, and never itself.
 */

/** What has been learnt about one snapshot's `SUPERSEDES` records so far. */
export interface SupersedesProgress {
  readonly supersededFileNames: readonly string[];
  /** Once an `UPDATE` has been seen, later `SUPERSEDES` records no longer count. */
  readonly hasSeenUpdate: boolean;
}

export const INITIAL_SUPERSEDES_PROGRESS: SupersedesProgress = Object.freeze({
  supersededFileNames: Object.freeze([]),
  hasSeenUpdate: false,
});

/** Folds newly decoded records of a snapshot segment into its {@link SupersedesProgress}. */
export function collectSupersedes(
  progress: SupersedesProgress,
  records: readonly SegmentRecord[],
): SupersedesProgress {
  let { supersededFileNames, hasSeenUpdate } = progress;
  for (const record of records) {
    if (record.type === RECORD_TYPE_UPDATE) {
      hasSeenUpdate = true;
    } else if (record.type === RECORD_TYPE_SUPERSEDES && !hasSeenUpdate) {
      supersededFileNames = [...supersededFileNames, ...decodeSupersedesPayload(record.payload)];
    }
  }
  return { supersededFileNames, hasSeenUpdate };
}

/** True when a segment ends in a valid `SEAL` with nothing unreadable or unsupported in it. */
export function isCompleteSegment(state: SegmentDecoderState): boolean {
  return state.isSealed && state.isSupported && state.problem === null;
}

/** One snapshot segment, as far as supersession is concerned. */
export interface SnapshotSummary {
  readonly fileName: string;
  readonly isComplete: boolean;
  readonly supersededFileNames: readonly string[];
}

/**
 * The file names superseded in one directory: everything named by a complete snapshot there. A
 * snapshot that is itself superseded still counts, because the snapshot that replaced it covers
 * everything it covered.
 */
export function findSupersededFileNames(snapshots: Iterable<SnapshotSummary>): Set<string> {
  const superseded = new Set<string>();
  for (const snapshot of snapshots) {
    if (!snapshot.isComplete) {
      continue;
    }
    for (const fileName of snapshot.supersededFileNames) {
      if (fileName !== snapshot.fileName) {
        superseded.add(fileName);
      }
    }
  }
  return superseded;
}
