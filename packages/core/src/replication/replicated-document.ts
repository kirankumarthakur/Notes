export type Unsubscribe = () => void;

/**
 * Where a change to a document came from.
 *
 * - `local`: an edit made through this instance's own API (persist it, make it undoable).
 * - `remote`: updates read from another replica's segments or from a sync (never undoable here).
 * - `history`: this instance's own undo or redo (persist it, but it is not a new undo step).
 */
export type ChangeOrigin = 'local' | 'remote' | 'history';

/**
 * The replication surface every CRDT-backed document exposes. Storage and sync see documents only
 * through this: opaque updates in, opaque updates out.
 *
 * An update is idempotent and commutative: applying one twice, or several in any order, yields
 * the same state.
 */
export interface ReplicatedDocument {
  /**
   * The CRDT client id this instance authors changes under. It is fresh for every instance, and
   * must be recorded in the document log (an `AUTHOR` record) before the first update is written.
   */
  readonly clientId: number;

  /**
   * Applies updates produced elsewhere. Safe to call with duplicates and in any order; updates
   * whose causal dependencies have not arrived yet are held and applied when they do.
   */
  applyUpdates(updates: readonly Uint8Array[]): void;

  /**
   * Subscribes to updates this instance produces (origins `local` and `history`). Each must be
   * appended to this replica's segment for the document. Not called for `remote` changes.
   */
  onLocalUpdate(listener: (update: Uint8Array) => void): Unsubscribe;

  /** The whole current state as a single update. */
  encodeState(): Uint8Array;

  /**
   * The current state restricted to structs authored under the given client ids, plus the full
   * delete set. This is what compaction writes; see docs/architecture/02-storage-format.md §5.
   */
  encodeAuthoredState(authorClientIds: readonly number[]): Uint8Array;

  /** Releases listeners and internal resources. The instance must not be used afterwards. */
  destroy(): void;
}
