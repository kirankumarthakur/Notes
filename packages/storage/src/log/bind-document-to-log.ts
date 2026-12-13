import type { ReplicatedDocument } from '@inkleaf/core';
import type { CompactionResult, DocumentLog } from './document-log';

/** A document kept in step with its log: see {@link bindDocumentToLog}. */
export interface DocumentLogBinding {
  /**
   * Applies what has arrived in the document's directory since the last read (another tab, a
   * sync). Resolves `true` when the document received anything.
   */
  refresh(): Promise<boolean>;
  /**
   * Compacts this replica's segments if enough have accumulated, after a refresh so that the
   * document matches the directory. Resolves `null` when compaction is not due.
   */
  compactIfDue(): Promise<CompactionResult | null>;
  /** Stops persisting the document's updates, then closes the log (flush and seal). */
  close(): Promise<void>;
  /** Stops persisting and releases the log without writing. Does not destroy the document. */
  destroy(): void;
}

/**
 * Opens a document from its log and keeps the two connected: loads every update on disk into
 * `document`, and from then on appends every update the document produces to `log`.
 *
 * The pieces an open page or notebook index needs, in the order that loses nothing: the
 * subscription is in place before the first read, so an edit made while loading is persisted.
 * While the log is read-only, updates the document still produces are not persisted; check
 * `log.isReadOnly` after binding and after each refresh, and stop editing.
 */
export async function bindDocumentToLog(
  document: ReplicatedDocument,
  log: DocumentLog,
): Promise<DocumentLogBinding> {
  const unsubscribe = document.onLocalUpdate((update) => {
    if (!log.isReadOnly) {
      log.append(update);
    }
  });
  try {
    document.applyUpdateBatches(await log.readAll());
  } catch (error) {
    unsubscribe();
    throw error;
  }

  const refresh = async (): Promise<boolean> => {
    const batches = await log.readNew();
    if (batches.length === 0) {
      return false;
    }
    document.applyUpdateBatches(batches);
    return true;
  };

  return {
    refresh,
    compactIfDue: async () => {
      await refresh();
      return (await log.isCompactionDue()) ? log.compact(document) : null;
    },
    close: async () => {
      // If closing fails the log stays open with its buffer, and so must the subscription.
      await log.close();
      unsubscribe();
    },
    destroy: () => {
      unsubscribe();
      log.destroy();
    },
  };
}
