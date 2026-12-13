import { parseReplicaId } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import { MemoryReplicaJournal } from './memory-replica-journal';
import { describeReplicaJournalContract } from './replica-journal-contract';

describeReplicaJournalContract('MemoryReplicaJournal', async () => ({
  journal: new MemoryReplicaJournal(),
}));

describe('MemoryReplicaJournal', () => {
  it('uses the replica id it is given', async () => {
    const replicaId = parseReplicaId('0123456789abcdef');
    expect(await new MemoryReplicaJournal(replicaId).getReplicaId()).toBe(replicaId);
  });

  it('closes every open segment on closeOpenSegments', async () => {
    const journal = new MemoryReplicaJournal();
    for (const path of ['index/a.ilog', 'pages/abc/b.ilog']) {
      await journal.recordSegmentCreated({
        path,
        createdAtMs: 1,
        isClosed: false,
        supersededAtMs: null,
      });
    }
    await journal.closeOpenSegments();
    expect((await journal.listSegments('index'))[0]?.isClosed).toBe(true);
    expect((await journal.listSegments('pages/abc'))[0]?.isClosed).toBe(true);
  });

  it('clones into an independent journal with the same id and entries', async () => {
    const journal = new MemoryReplicaJournal();
    await journal.recordSegmentCreated({
      path: 'index/a.ilog',
      createdAtMs: 1,
      isClosed: false,
      supersededAtMs: null,
    });
    const clone = journal.clone();
    await clone.markSegmentClosed('index/a.ilog');
    await clone.recordSegmentCreated({
      path: 'index/b.ilog',
      createdAtMs: 2,
      isClosed: false,
      supersededAtMs: null,
    });

    expect(await clone.getReplicaId()).toBe(await journal.getReplicaId());
    expect(await clone.listSegments('index')).toHaveLength(2);
    expect(await journal.listSegments('index')).toEqual([
      { path: 'index/a.ilog', createdAtMs: 1, isClosed: false, supersededAtMs: null },
    ]);
  });
});
