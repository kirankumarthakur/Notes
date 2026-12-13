export type Unsubscribe = () => void;

/**
 * Where a change to a document came from.
 *
 * - `local`: an edit made through this instance (persist it, make it undoable).
 * - `remote`: updates read from segments or from a sync (never undoable here).
 * - `history`: this instance's own undo or redo (persist it, but it is not a new undo step).
 */
export type ChangeOrigin = 'local' | 'remote' | 'history';

/**
 * The updates of one segment file, in file order. Batching by segment lets the document fold
 * each file's updates together before applying them, which keeps loading linear.
 */
export type UpdateBatch = readonly Uint8Array[];

/**
 * The replication surface every CRDT-backed document exposes. Storage and sync see documents only
 * through this: opaque updates in, opaque updates out.
 *
 * An update is idempotent and commutative: applying one twice, or several in any order, yields
 * the same state.
 */
export interface ReplicatedDocument {
  /**
   * Applies updates produced elsewhere, as one change. Safe with duplicates and in any order;
   * updates whose causal dependencies have not arrived yet are held and applied when they do.
   */
  applyUpdateBatches(batches: readonly UpdateBatch[]): void;

  /**
   * Subscribes to updates this instance produces (origins `local` and `history`). Each must be
   * appended to this session's segment for the document. Not called for `remote` changes.
   */
  onLocalUpdate(listener: (update: Uint8Array) => void): Unsubscribe;

  /** The whole current state as a single update. */
  encodeState(): Uint8Array;

  /** True while updates are held waiting for dependencies that have not arrived. */
  readonly hasPendingUpdates: boolean;

  /**
   * Compaction's encoder: the current state restricted to the CRDT clients that authored structs
   * in `updates`, plus the full delete set. Deleted content is dropped. See the format
   * specification §5.
   */
  encodeStateAuthoredIn(updates: readonly Uint8Array[]): Uint8Array;

  /**
   * True when a fresh document built from exactly `updates` would equal this one (same state
   * vector, same delete set). Compaction's safety check before anything is superseded.
   */
  isEquivalentTo(updates: readonly Uint8Array[]): boolean;

  /** Releases listeners and internal resources. The instance must not be used afterwards. */
  destroy(): void;
}
