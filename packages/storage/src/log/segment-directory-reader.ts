import type { FileEntry } from '../file-system/notebook-file-system';
import type { SegmentFileName } from '../layout';
import { directoryOfPath, fileNameOfPath, parseSegmentFileName } from '../layout';
import type { SegmentProblem } from './segment-codec';
import type { SegmentSource } from './segment-cursor';
import { SegmentCursor } from './segment-cursor';
import { findSupersededFileNames } from './supersession';

/** Where the reader gets a directory's files from. */
export interface SegmentDirectorySource extends SegmentSource {
  list(prefix: string): Promise<FileEntry[]>;
}

/** The new updates of one segment, in file order. */
export interface SegmentUpdates {
  readonly path: string;
  readonly updates: readonly Uint8Array[];
}

/** One segment file of the directory, as of the last read. */
export interface SegmentStatus {
  readonly path: string;
  readonly name: SegmentFileName;
  /** A complete snapshot in the directory names this file. */
  readonly isSuperseded: boolean;
  /** Ends in a valid `SEAL`. False for a superseded log segment, which is never read. */
  readonly isComplete: boolean;
  readonly updateCount: number;
  readonly problem: SegmentProblem | null;
}

interface ListedSegment {
  readonly path: string;
  readonly size: number;
  readonly name: SegmentFileName;
}

/**
 * Reads the segments of one document directory incrementally.
 *
 * The first `read()` returns every update of every segment that is not superseded; later calls
 * list the directory again and fetch only bytes that were not there before. Supersession is
 * recomputed from the complete snapshots present at each call.
 */
export class SegmentDirectoryReader {
  private cursors = new Map<string, SegmentCursor>();
  /** Cursors holding decoded updates that were not handed out because the file was superseded. */
  private readonly withheldPaths = new Set<string>();
  private supersededPaths = new Set<string>();
  private listed: readonly ListedSegment[] = [];

  constructor(
    private readonly source: SegmentDirectorySource,
    private readonly directory: string,
  ) {}

  /** Forgets every reading position, so that the next `read()` starts from the beginning. */
  reset(): void {
    this.cursors = new Map();
    this.withheldPaths.clear();
    this.supersededPaths = new Set();
    this.listed = [];
  }

  /** True when a segment read so far has a header or a `REQUIRES` record this reader cannot honour. */
  get isReadOnly(): boolean {
    for (const cursor of this.cursors.values()) {
      if (!cursor.decoderState.isSupported) {
        return true;
      }
    }
    return false;
  }

  /** Every segment file listed by the last `read()`, ordered by (replica id, number, nonce). */
  segments(): SegmentStatus[] {
    return this.listed.map((segment) => {
      const cursor = this.cursors.get(segment.path);
      return {
        path: segment.path,
        name: segment.name,
        isSuperseded: this.supersededPaths.has(segment.path),
        isComplete: cursor?.isComplete ?? false,
        updateCount: cursor?.updateCount ?? 0,
        problem: cursor?.decoderState.problem ?? null,
      };
    });
  }

  /**
   * Lists the directory, reads what is new, and returns the new updates of each segment that is
   * not superseded, ordered by (replica id, number, nonce).
   */
  async read(): Promise<SegmentUpdates[]> {
    // Cursors are captured so that a `reset()` during the read cannot mix old and new state.
    const cursors = this.cursors;
    const listed = await this.listSegments();
    const listedPaths = new Set(listed.map((segment) => segment.path));
    for (const path of cursors.keys()) {
      if (!listedPaths.has(path)) {
        cursors.delete(path);
        this.withheldPaths.delete(path);
      }
    }

    const newUpdates = new Map<string, Uint8Array[]>();
    const readNewBytes = async (segments: readonly ListedSegment[]): Promise<void> => {
      await Promise.all(
        segments.map(async (segment) => {
          let cursor = cursors.get(segment.path);
          if (cursor === undefined) {
            cursor = new SegmentCursor(segment.path, segment.name.kind);
            cursors.set(segment.path, cursor);
          }
          if (cursor.hasUnreadBytes(segment.size)) {
            const updates = await cursor.readNew(this.source);
            if (updates.length > 0) {
              newUpdates.set(segment.path, updates);
            }
          }
        }),
      );
    };

    // Snapshots first: they decide which log segments need not be read at all.
    const snapshots = listed.filter((segment) => segment.name.kind === 'snapshot');
    await readNewBytes(snapshots);
    const supersededFileNames = findSupersededFileNames(
      snapshots.flatMap((segment) => cursors.get(segment.path)?.snapshotSummary ?? []),
    );
    const isSuperseded = (segment: ListedSegment): boolean =>
      supersededFileNames.has(fileNameOfPath(segment.path));
    await readNewBytes(
      listed.filter((segment) => segment.name.kind === 'log' && !isSuperseded(segment)),
    );

    const result: SegmentUpdates[] = [];
    for (const segment of listed) {
      if (isSuperseded(segment)) {
        if (newUpdates.has(segment.path)) {
          this.withheldPaths.add(segment.path);
        }
        continue;
      }
      if (this.withheldPaths.delete(segment.path)) {
        // No longer superseded (the snapshot naming it is gone): hand out everything it holds.
        const cursor = new SegmentCursor(segment.path, segment.name.kind);
        cursors.set(segment.path, cursor);
        newUpdates.set(segment.path, await cursor.readNew(this.source));
      }
      const updates = newUpdates.get(segment.path);
      if (updates !== undefined && updates.length > 0) {
        result.push({ path: segment.path, updates });
      }
    }

    if (cursors === this.cursors) {
      this.listed = listed;
      this.supersededPaths = new Set(listed.filter(isSuperseded).map((segment) => segment.path));
    }
    return result;
  }

  /**
   * Tells the reader about bytes the session itself appended at `offset`, so that it does not
   * fetch and hand back the session's own updates. Ignored unless the reader had read the file
   * exactly up to `offset`.
   */
  noteAppended(path: string, offset: number, bytes: Uint8Array): void {
    const name = parseSegmentFileName(fileNameOfPath(path));
    if (name === null || directoryOfPath(path) !== this.directory) {
      return;
    }
    let cursor = this.cursors.get(path);
    if (cursor === undefined) {
      if (offset !== 0) {
        return;
      }
      cursor = new SegmentCursor(path, name.kind);
      this.cursors.set(path, cursor);
    }
    if (cursor.decoderState.consumedOffset === offset && cursor.observedSize === offset) {
      cursor.ingest(bytes);
    }
  }

  private async listSegments(): Promise<ListedSegment[]> {
    const entries = await this.source.list(`${this.directory}/`);
    const listed: ListedSegment[] = [];
    for (const entry of entries) {
      const name =
        directoryOfPath(entry.path) === this.directory
          ? parseSegmentFileName(fileNameOfPath(entry.path))
          : null;
      if (name !== null) {
        listed.push({ path: entry.path, size: entry.size, name });
      }
    }
    return listed.sort(compareSegments);
  }
}

function compareSegments(left: ListedSegment, right: ListedSegment): number {
  return (
    compareStrings(left.name.replicaId, right.name.replicaId) ||
    left.name.segmentNumber - right.name.segmentNumber ||
    compareStrings(left.name.nonce, right.name.nonce) ||
    compareStrings(left.path, right.path)
  );
}

/** Code-unit order: the same on every device, unlike locale-aware comparison. */
function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
