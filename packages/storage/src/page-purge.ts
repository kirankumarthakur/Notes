import type { PageId } from '@inkleaf/core';
import { isIdString } from '@inkleaf/core';
import type { NotebookFileSystem } from './file-system/notebook-file-system';
import type { ReplicaJournal } from './journal/replica-journal';
import { pageDirectory } from './layout';

/**
 * Deletes the directories of pages that have been deleted for good (their node in the notebook
 * index carries `deletedAt`; format specification §4.2). This is the one case in which a store
 * deletes files it did not create: a tombstoned page is never read, written or transferred again.
 *
 * Pass the replica's journal to also drop its entries for those directories. Returns the paths
 * that were removed.
 * @throws RangeError when an id is malformed
 */
export async function purgeDeletedPages(
  fileSystem: NotebookFileSystem,
  deletedPageIds: Iterable<PageId>,
  journal?: ReplicaJournal,
): Promise<string[]> {
  const removedPaths: string[] = [];
  for (const pageId of new Set(deletedPageIds)) {
    if (!isIdString(pageId)) {
      throw new RangeError(`Not a valid page id: ${JSON.stringify(pageId)}`);
    }
    const directory = pageDirectory(pageId);
    const entries = await fileSystem.list(`${directory}/`);
    await Promise.all(entries.map((entry) => fileSystem.remove(entry.path)));
    removedPaths.push(...entries.map((entry) => entry.path));
    if (journal !== undefined) {
      const journalled = await journal.listSegments(directory);
      await journal.forgetSegments(journalled.map((segment) => segment.path));
    }
  }
  return removedPaths;
}
