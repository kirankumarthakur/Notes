import type { FileEntry, SegmentSource } from '@inkleaf/storage';
import { classifyPath, directoryOfPath, SegmentCursor } from '@inkleaf/storage';
import type { CompleteSnapshot } from './sync-plan';

/**
 * What a sync knows about snapshot segments: which are complete, how long a complete one is,
 * and what it supersedes.
 *
 * Everything is learnt from the local copies, each byte read once: a snapshot arrives locally
 * before anything is decided on its strength, so the remote's copies never need to be read just
 * to be understood. Because a path's bytes are the same in every store, a fact learnt here holds
 * for any store that has the snapshot at its complete length.
 */
export class SnapshotCatalog {
  private readonly cursors = new Map<string, SegmentCursor>();

  constructor(private readonly source: SegmentSource) {}

  /**
   * Reads the bytes of the snapshots among `entries` that have not been read yet. `entries` is
   * a listing of the source this catalog was created over.
   */
  async refresh(entries: readonly FileEntry[]): Promise<void> {
    const reads: Promise<unknown>[] = [];
    for (const entry of entries) {
      const classified = classifyPath(entry.path);
      if (classified.kind !== 'segment' || classified.name.kind !== 'snapshot') {
        continue;
      }
      let cursor = this.cursors.get(entry.path);
      if (cursor === undefined) {
        cursor = new SegmentCursor(entry.path, 'snapshot');
        this.cursors.set(entry.path, cursor);
      }
      // A complete snapshot has nothing more to say, however long a listing claims it is.
      if (!cursor.isComplete && cursor.hasUnreadBytes(entry.size)) {
        reads.push(cursor.readNew(this.source));
      }
    }
    await Promise.all(reads);
  }

  /** Every snapshot read so far that ends in a valid `SEAL`. */
  completeSnapshots(): CompleteSnapshot[] {
    const snapshots: CompleteSnapshot[] = [];
    for (const [path, cursor] of this.cursors) {
      const summary = cursor.snapshotSummary;
      if (!summary.isComplete) {
        continue;
      }
      const directory = directoryOfPath(path);
      snapshots.push({
        path,
        // Complete means decoded to its last byte, so what was read is the whole file.
        sizeBytes: cursor.observedSize,
        supersededPaths: summary.supersededFileNames
          .filter((fileName) => fileName !== summary.fileName)
          .map((fileName) => `${directory}/${fileName}`),
      });
    }
    return snapshots;
  }

  /** Forgets snapshots that no store lists any more. */
  forgetExcept(listedPaths: ReadonlySet<string>): void {
    for (const path of this.cursors.keys()) {
      if (!listedPaths.has(path)) {
        this.cursors.delete(path);
      }
    }
  }
}
