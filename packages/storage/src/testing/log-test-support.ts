import type { NotebookFileSystem } from '../file-system/notebook-file-system';
import { MemoryReplicaJournal } from '../journal/memory-replica-journal';
import { DocumentLog } from '../log/document-log';
import { GrowOnlySetDocument } from './grow-only-set-document';

/**
 * Loads a document the way a replica that has never seen it would: a fresh journal, a fresh
 * log, `readAll`, apply. The returned document is the ground truth of what a directory holds.
 */
export async function loadSetDocument(
  fileSystem: NotebookFileSystem,
  directory: string,
): Promise<GrowOnlySetDocument> {
  const log = new DocumentLog(fileSystem, new MemoryReplicaJournal(), directory);
  const document = new GrowOnlySetDocument('reader');
  document.applyUpdateBatches(await log.readAll());
  log.destroy();
  return document;
}
