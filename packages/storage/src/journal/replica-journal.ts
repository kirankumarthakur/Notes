import type { ReplicaId } from '@inkleaf/core';

/**
 * A replica's private record of the segments it created in one notebook.
 *
 * It lives outside the notebook folder and is never synced. It is what entitles a replica to
 * compact a segment: file names alone are not proof of authorship, because a folder can be
 * restored from a backup or a browser profile cloned. If a journal is lost, the replica simply
 * starts a new one under a new id; its old segments remain valid and are never compacted.
 */
export interface ReplicaJournal {
  /** This replica's id for the notebook, created on first use and stable thereafter. */
  getReplicaId(): Promise<ReplicaId>;

  /**
   * Records that this replica is about to create a segment. Must be durable before the file is
   * created, so that no segment exists that its creator does not know about.
   */
  recordSegmentCreated(entry: JournalSegment): Promise<void>;

  /** Marks a segment closed: this replica will never append to it again. */
  markSegmentClosed(path: string): Promise<void>;

  /** Marks segments superseded by a snapshot this replica wrote at `supersededAtMs`. */
  markSegmentsSuperseded(paths: readonly string[], supersededAtMs: number): Promise<void>;

  /** Forgets segments this replica has deleted. */
  forgetSegments(paths: readonly string[]): Promise<void>;

  /** Every journalled segment in `directory`, in creation order. */
  listSegments(directory: string): Promise<JournalSegment[]>;

  /**
   * Closes every segment still open. Called once when a notebook is opened: segments left open
   * belong to sessions that have ended.
   */
  closeOpenSegments(): Promise<void>;
}

export interface JournalSegment {
  /** Notebook-relative path of the segment file. */
  readonly path: string;
  readonly createdAtMs: number;
  /** False only while the creating session may still append to it. */
  readonly isClosed: boolean;
  /** When a snapshot written by this replica superseded this segment, or `null`. */
  readonly supersededAtMs: number | null;
}
