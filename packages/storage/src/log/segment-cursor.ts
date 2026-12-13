import type { ByteRange } from '../file-system/notebook-file-system';
import type { SegmentKind } from '../layout';
import { fileNameOfPath } from '../layout';
import type { SegmentDecoderState } from './segment-codec';
import { createSegmentDecoderState, decodeSegment, RECORD_TYPE_UPDATE } from './segment-codec';
import type { SnapshotSummary, SupersedesProgress } from './supersession';
import { collectSupersedes, INITIAL_SUPERSEDES_PROGRESS, isCompleteSegment } from './supersession';

/** Anything segment bytes can be read from: a `NotebookFileSystem`, or the far side of a sync. */
export interface SegmentSource {
  read(path: string, range?: ByteRange): Promise<Uint8Array | null>;
}

/**
 * The reading position in one segment file: how far it has been decoded and what was learnt on
 * the way. Reading again fetches only the bytes past that position.
 */
export class SegmentCursor {
  private state: SegmentDecoderState = createSegmentDecoderState();
  private supersedes: SupersedesProgress = INITIAL_SUPERSEDES_PROGRESS;
  private sizeAtLastRead = 0;
  private updates = 0;

  constructor(
    readonly path: string,
    readonly kind: SegmentKind,
  ) {}

  get decoderState(): SegmentDecoderState {
    return this.state;
  }

  /** `UPDATE` records decoded so far. */
  get updateCount(): number {
    return this.updates;
  }

  /** The file's size the last time it was read; bytes past it have not been looked at. */
  get observedSize(): number {
    return this.sizeAtLastRead;
  }

  get isComplete(): boolean {
    return isCompleteSegment(this.state);
  }

  /** What this segment supersedes. Always nothing for a log segment. */
  get snapshotSummary(): SnapshotSummary {
    return {
      fileName: fileNameOfPath(this.path),
      isComplete: this.kind === 'snapshot' && this.isComplete,
      supersededFileNames: this.kind === 'snapshot' ? this.supersedes.supersededFileNames : [],
    };
  }

  /** True when a file listed at `listedSize` has bytes this cursor has not read. */
  hasUnreadBytes(listedSize: number): boolean {
    return listedSize > this.sizeAtLastRead;
  }

  /**
   * Reads the file from the consumed offset to its end and returns the payloads of the new
   * `UPDATE` records. A file that has disappeared yields nothing.
   */
  async readNew(source: SegmentSource): Promise<Uint8Array[]> {
    const startOffset = this.state.consumedOffset;
    const bytes = await source.read(this.path, { offset: startOffset });
    // If the cursor moved while the read was in flight (the session's own writer advanced it),
    // these bytes no longer start where the decoder is.
    if (bytes === null || this.state.consumedOffset !== startOffset) {
      return [];
    }
    return this.ingest(bytes);
  }

  /**
   * Decodes `bytes`, which must be the file's content from the consumed offset to its current
   * end, and returns the payloads of the `UPDATE` records in them.
   */
  ingest(bytes: Uint8Array): Uint8Array[] {
    const { records, state } = decodeSegment(bytes, this.state);
    this.sizeAtLastRead = this.state.consumedOffset + bytes.length;
    this.state = state;
    if (this.kind === 'snapshot') {
      this.supersedes = collectSupersedes(this.supersedes, records);
    }
    const updates = records
      .filter((record) => record.type === RECORD_TYPE_UPDATE)
      .map((record) => record.payload);
    this.updates += updates.length;
    return updates;
  }
}
