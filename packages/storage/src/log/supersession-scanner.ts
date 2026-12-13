import type { FileEntry } from '../file-system/notebook-file-system';
import { classifyPath, fileNameOfPath } from '../layout';
import type { SegmentSource } from './segment-cursor';
import { SegmentCursor } from './segment-cursor';
import { findSupersededFileNames } from './supersession';

/**
 * Works out which segment files of a store are superseded, reading only its snapshot segments
 * and each of those only once: a snapshot's bytes never change, so what was learnt from them is
 * kept, and a snapshot still arriving is read again only from where it left off.
 *
 * One scanner serves one store (one file system, or one remote); do not share it between stores
 * that may hold different prefixes of the same file.
 */
export class SupersessionScanner {
  private readonly cursors = new Map<string, SegmentCursor>();

  constructor(private readonly source: SegmentSource) {}

  /**
   * The paths among `entries` that a complete snapshot in the same directory supersedes.
   * `entries` is a listing of the store, or of any part of it that includes whole directories.
   */
  async findSupersededPaths(entries: readonly FileEntry[]): Promise<Set<string>> {
    const snapshotsByDirectory = new Map<string, SegmentCursor[]>();
    const listedPaths = new Set<string>();
    const reads: Promise<unknown>[] = [];
    for (const entry of entries) {
      listedPaths.add(entry.path);
      const classified = classifyPath(entry.path);
      if (classified.kind !== 'segment' || classified.name.kind !== 'snapshot') {
        continue;
      }
      let cursor = this.cursors.get(entry.path);
      if (cursor === undefined) {
        cursor = new SegmentCursor(entry.path, 'snapshot');
        this.cursors.set(entry.path, cursor);
      }
      if (cursor.hasUnreadBytes(entry.size)) {
        reads.push(cursor.readNew(this.source));
      }
      const siblings = snapshotsByDirectory.get(classified.directory) ?? [];
      siblings.push(cursor);
      snapshotsByDirectory.set(classified.directory, siblings);
    }
    await Promise.all(reads);

    const supersededPaths = new Set<string>();
    for (const [directory, cursors] of snapshotsByDirectory) {
      const summaries = cursors.map((cursor) => cursor.snapshotSummary);
      for (const fileName of findSupersededFileNames(summaries)) {
        const path = `${directory}/${fileName}`;
        if (listedPaths.has(path)) {
          supersededPaths.add(path);
        }
      }
    }
    return supersededPaths;
  }

  /** Forgets what was learnt about snapshots that are no longer listed. */
  forgetExcept(entries: readonly FileEntry[]): void {
    const listedPaths = new Set(entries.map((entry) => entry.path));
    for (const path of this.cursors.keys()) {
      if (!listedPaths.has(path)) {
        this.cursors.delete(path);
      }
    }
  }

  /** True when the snapshot at `path` has been read and ends in a valid `SEAL`. */
  isCompleteSnapshot(path: string): boolean {
    return this.cursors.get(path)?.snapshotSummary.isComplete ?? false;
  }

  /** The file names the snapshot at `path` names, complete or not; empty if it was never read. */
  supersededFileNamesOf(path: string): readonly string[] {
    const summary = this.cursors.get(path)?.snapshotSummary;
    return summary === undefined
      ? []
      : summary.supersededFileNames.filter((fileName) => fileName !== fileNameOfPath(path));
  }
}
