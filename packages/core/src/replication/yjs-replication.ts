import * as Y from 'yjs';
import { notifyListeners } from './notify-listeners';
import type {
  ChangeOrigin,
  ReplicatedDocument,
  Unsubscribe,
  UpdateBatch,
} from './replicated-document';

/**
 * The Yjs plumbing shared by every CRDT-backed document: transaction origins, batched loading and
 * the three operations compaction needs (format specification §5).
 */

/** Origin of transactions made through a document's own API: persisted and undoable. */
export const LOCAL_ORIGIN = Symbol('inkleaf.local');
/** Origin of {@link ReplicatedDocument.applyUpdateBatches}: neither persisted nor undoable. */
export const REMOTE_ORIGIN = Symbol('inkleaf.remote');

/**
 * Updates are folded this many at a time. Folding everything at once would hold one decoder per
 * update; folding in bounded chunks keeps memory flat and the work linear.
 */
const MERGE_CHUNK_SIZE = 64;

/** Creates the Yjs document behind a replicated document, configured as the format requires. */
export function createYjsDocument(): Y.Doc {
  return new Y.Doc({ gc: true });
}

/** Maps a Yjs transaction origin onto the three origins the rest of the workspace knows. */
export function changeOriginOf(transaction: Y.Transaction): ChangeOrigin {
  if (transaction.origin === REMOTE_ORIGIN) {
    return 'remote';
  }
  // Yjs runs undo and redo in transactions whose origin is the undo manager itself.
  return transaction.origin instanceof Y.UndoManager ? 'history' : 'local';
}

function isReadableUpdate(update: Uint8Array): boolean {
  try {
    Y.decodeUpdateV2(update);
    return true;
  } catch {
    return false;
  }
}

function mergeInChunks(updates: readonly Uint8Array[]): Uint8Array[] {
  let blobs = updates;
  while (blobs.length > 1) {
    const merged: Uint8Array[] = [];
    for (let start = 0; start < blobs.length; start += MERGE_CHUNK_SIZE) {
      merged.push(Y.mergeUpdatesV2(blobs.slice(start, start + MERGE_CHUNK_SIZE)));
    }
    blobs = merged;
  }
  return [...blobs];
}

/**
 * Folds the updates of one batch into as few blobs as possible — one, unless some of the bytes
 * are not Yjs updates, in which case those are dropped and the rest still load.
 */
function foldUpdates(updates: readonly Uint8Array[]): Uint8Array[] {
  try {
    return mergeInChunks(updates);
  } catch {
    // Something in the batch is not an update. Find out what, and keep everything else.
  }
  const readable = updates.filter(isReadableUpdate);
  try {
    return mergeInChunks(readable);
  } catch {
    return readable;
  }
}

function tryApplyUpdate(document: Y.Doc, update: Uint8Array): boolean {
  try {
    Y.applyUpdateV2(document, update, REMOTE_ORIGIN);
    return true;
  } catch {
    // Bytes that are not a Yjs update: another writer's mistake must not stop a document loading.
    return false;
  }
}

function applyFoldedBatches(document: Y.Doc, batches: readonly UpdateBatch[]): void {
  if (batches.every((batch) => batch.length === 0)) {
    return;
  }
  document.transact(() => {
    for (const batch of batches) {
      const updates = batch.filter((update) => update.length > 0);
      const blobs = foldUpdates(updates);
      let isApplied = true;
      for (const blob of blobs) {
        isApplied = tryApplyUpdate(document, blob) && isApplied;
      }
      if (!isApplied && blobs.length < updates.length) {
        // An update that folds but cannot be applied took the good ones in its blob down with
        // it. Applying is idempotent, so go through the batch again one update at a time.
        for (const update of updates) {
          tryApplyUpdate(document, update);
        }
      }
    }
  }, REMOTE_ORIGIN);
}

function hasPendingUpdates(document: Y.Doc): boolean {
  return document.store.pendingStructs !== null || document.store.pendingDs !== null;
}

function stateVectorOf(document: Y.Doc): Map<number, number> {
  return Y.decodeStateVector(Y.encodeStateVector(document));
}

function equalStateVectors(first: Map<number, number>, second: Map<number, number>): boolean {
  const clocksMatch = (from: Map<number, number>, to: Map<number, number>): boolean => {
    for (const [client, clock] of from) {
      if ((to.get(client) ?? 0) !== clock) {
        return false;
      }
    }
    return true;
  };
  return clocksMatch(first, second) && clocksMatch(second, first);
}

/** The CRDT client ids that authored structs in `updates`, read from the update bytes. */
function authorsOf(updates: readonly Uint8Array[]): Set<number> {
  const authors = new Set<number>();
  for (const update of updates) {
    if (update.length === 0) {
      continue;
    }
    try {
      for (const client of Y.parseUpdateMetaV2(update).from.keys()) {
        authors.add(client);
      }
    } catch {
      // Not an update, so it was never applied either and there is nothing of it to carry over.
    }
  }
  return authors;
}

/**
 * The {@link ReplicatedDocument} surface of one Yjs document. Page and notebook-index documents
 * own a `Y.Doc` and delegate their replication methods to an instance of this.
 */
export class YjsReplication implements ReplicatedDocument {
  private readonly localUpdateListeners = new Set<(update: Uint8Array) => void>();

  constructor(private readonly document: Y.Doc) {
    document.on('updateV2', this.handleUpdate);
  }

  applyUpdateBatches(batches: readonly UpdateBatch[]): void {
    applyFoldedBatches(this.document, batches);
  }

  onLocalUpdate(listener: (update: Uint8Array) => void): Unsubscribe {
    // Wrapped so that subscribing the same function twice gives two independent subscriptions.
    const subscription = (update: Uint8Array): void => listener(update);
    this.localUpdateListeners.add(subscription);
    return () => {
      this.localUpdateListeners.delete(subscription);
    };
  }

  encodeState(): Uint8Array {
    return Y.encodeStateAsUpdateV2(this.document);
  }

  get hasPendingUpdates(): boolean {
    return hasPendingUpdates(this.document);
  }

  encodeStateAuthoredIn(updates: readonly Uint8Array[]): Uint8Array {
    const authors = authorsOf(updates);
    // A state vector that claims everything from every other client and nothing from the
    // authors makes Yjs encode exactly the authors' structs, and always the full delete set.
    const claimed = new Map<number, number>();
    for (const [client, clock] of stateVectorOf(this.document)) {
      if (!authors.has(client)) {
        claimed.set(client, clock);
      }
    }
    return Y.encodeStateAsUpdateV2(this.document, Y.encodeStateVector(claimed));
  }

  isEquivalentTo(updates: readonly Uint8Array[]): boolean {
    if (hasPendingUpdates(this.document)) {
      return false;
    }
    const scratch = createYjsDocument();
    try {
      applyFoldedBatches(scratch, [updates]);
      return (
        !hasPendingUpdates(scratch) &&
        equalStateVectors(stateVectorOf(scratch), stateVectorOf(this.document)) &&
        Y.equalDeleteSets(
          Y.createDeleteSetFromStructStore(scratch.store),
          Y.createDeleteSetFromStructStore(this.document.store),
        )
      );
    } finally {
      scratch.destroy();
    }
  }

  destroy(): void {
    this.document.off('updateV2', this.handleUpdate);
    this.localUpdateListeners.clear();
  }

  private readonly handleUpdate = (
    update: Uint8Array,
    _origin: unknown,
    _document: Y.Doc,
    transaction: Y.Transaction,
  ): void => {
    if (transaction.origin === REMOTE_ORIGIN) {
      return;
    }
    notifyListeners(this.localUpdateListeners, update);
  };
}
