import type { ReplicaId } from '@inkleaf/core';
import { createReplicaId } from '@inkleaf/core';
import { directoryOfPath } from '../layout';
import type { JournalSegment, ReplicaJournal } from './replica-journal';

/**
 * A replica journal held in memory: tests, the sync simulation and ephemeral notebooks.
 */
export class MemoryReplicaJournal implements ReplicaJournal {
  /** Insertion-ordered, which is creation order. */
  private readonly segments = new Map<string, JournalSegment>();
  private readonly replicaId: ReplicaId;

  constructor(replicaId: ReplicaId = createReplicaId()) {
    this.replicaId = replicaId;
  }

  /**
   * An independent copy of the journal as it is now: what a cloned browser profile, or a profile
   * restored from a backup, starts from.
   */
  clone(): MemoryReplicaJournal {
    const copy = new MemoryReplicaJournal(this.replicaId);
    for (const [path, segment] of this.segments) {
      copy.segments.set(path, segment);
    }
    return copy;
  }

  async getReplicaId(): Promise<ReplicaId> {
    return this.replicaId;
  }

  async recordSegmentCreated(entry: JournalSegment): Promise<void> {
    this.segments.set(entry.path, { ...entry });
  }

  async markSegmentClosed(path: string): Promise<void> {
    const segment = this.segments.get(path);
    if (segment !== undefined) {
      this.segments.set(path, { ...segment, isClosed: true });
    }
  }

  async markSegmentsSuperseded(paths: readonly string[], supersededAtMs: number): Promise<void> {
    for (const path of paths) {
      const segment = this.segments.get(path);
      if (segment !== undefined) {
        this.segments.set(path, { ...segment, supersededAtMs });
      }
    }
  }

  async forgetSegments(paths: readonly string[]): Promise<void> {
    for (const path of paths) {
      this.segments.delete(path);
    }
  }

  async listSegments(directory: string): Promise<JournalSegment[]> {
    return [...this.segments.values()]
      .filter((segment) => directoryOfPath(segment.path) === directory)
      .map((segment) => ({ ...segment }));
  }

  async closeOpenSegments(): Promise<void> {
    for (const [path, segment] of this.segments) {
      if (!segment.isClosed) {
        this.segments.set(path, { ...segment, isClosed: true });
      }
    }
  }
}
