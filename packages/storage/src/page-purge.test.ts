import type { PageId } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import { MemoryFileSystem } from './file-system/memory-file-system';
import { MemoryReplicaJournal } from './journal/memory-replica-journal';
import { purgeDeletedPages } from './page-purge';

const PAGE_A = 'aaaaaaaaaaaaaaaa' as PageId;
const PAGE_B = 'bbbbbbbbbbbbbbbb' as PageId;
const PAGE_AB = 'aaaaaaaaaaaaaaab' as PageId;

async function createNotebook(): Promise<MemoryFileSystem> {
  const fileSystem = new MemoryFileSystem();
  for (const path of [
    'inkleaf.json',
    'index/r-000001-n.ilog',
    `pages/${PAGE_A}/one.ilog`,
    `pages/${PAGE_A}/two.isnap`,
    `pages/${PAGE_A}/stray-file.txt`,
    `pages/${PAGE_B}/one.ilog`,
    `pages/${PAGE_AB}/one.ilog`,
    'assets/ab/blob',
  ]) {
    await fileSystem.append(path, Uint8Array.of(1));
  }
  return fileSystem;
}

const listPaths = async (fileSystem: MemoryFileSystem): Promise<string[]> =>
  (await fileSystem.list('')).map((entry) => entry.path).sort();

describe('purgeDeletedPages', () => {
  it('removes every file of the deleted pages and nothing else', async () => {
    const fileSystem = await createNotebook();
    const removed = await purgeDeletedPages(fileSystem, [PAGE_A]);
    expect(removed.sort()).toEqual([
      `pages/${PAGE_A}/one.ilog`,
      `pages/${PAGE_A}/stray-file.txt`,
      `pages/${PAGE_A}/two.isnap`,
    ]);
    expect(await listPaths(fileSystem)).toEqual([
      'assets/ab/blob',
      'index/r-000001-n.ilog',
      'inkleaf.json',
      `pages/${PAGE_AB}/one.ilog`,
      `pages/${PAGE_B}/one.ilog`,
    ]);
  });

  it('accepts several ids, repeated ids, and pages that have no directory', async () => {
    const fileSystem = await createNotebook();
    const neverWritten = 'cccccccccccccccc' as PageId;
    const removed = await purgeDeletedPages(fileSystem, new Set([PAGE_A, PAGE_B, neverWritten]));
    expect(removed).toHaveLength(4);
    expect(await purgeDeletedPages(fileSystem, [PAGE_A, PAGE_A])).toEqual([]);
    expect(await listPaths(fileSystem)).toEqual([
      'assets/ab/blob',
      'index/r-000001-n.ilog',
      'inkleaf.json',
      `pages/${PAGE_AB}/one.ilog`,
    ]);
  });

  it('does nothing for no ids', async () => {
    const fileSystem = await createNotebook();
    expect(await purgeDeletedPages(fileSystem, [])).toEqual([]);
    expect(await listPaths(fileSystem)).toHaveLength(8);
  });

  it('rejects a malformed id before deleting anything', async () => {
    const fileSystem = await createNotebook();
    for (const badId of ['', '..', 'aaaaaaaaaaaaaaaa/..', 'short']) {
      await expect(purgeDeletedPages(fileSystem, [badId as PageId])).rejects.toBeInstanceOf(
        RangeError,
      );
    }
    expect(await listPaths(fileSystem)).toHaveLength(8);
  });

  it('forgets the journal’s entries for the purged pages when given the journal', async () => {
    const fileSystem = await createNotebook();
    const journal = new MemoryReplicaJournal();
    for (const path of [`pages/${PAGE_A}/one.ilog`, `pages/${PAGE_B}/one.ilog`]) {
      await journal.recordSegmentCreated({
        path,
        createdAtMs: 1,
        isClosed: true,
        supersededAtMs: null,
      });
    }
    await purgeDeletedPages(fileSystem, [PAGE_A], journal);
    expect(await journal.listSegments(`pages/${PAGE_A}`)).toEqual([]);
    expect(await journal.listSegments(`pages/${PAGE_B}`)).toHaveLength(1);
  });
});
