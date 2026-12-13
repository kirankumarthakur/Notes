import { isIdString } from '@inkleaf/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { JournalSegment, ReplicaJournal } from './replica-journal';

/** One journal over fresh, empty storage, and how to dispose of it. */
export interface ReplicaJournalUnderTest {
  readonly journal: ReplicaJournal;
  readonly dispose?: () => Promise<void>;
}

const openSegment = (path: string, createdAtMs = 1_000): JournalSegment => ({
  path,
  createdAtMs,
  isClosed: false,
  supersededAtMs: null,
});

/**
 * The behaviour every {@link ReplicaJournal} adapter must have. Each adapter's test file calls
 * this once.
 */
export function describeReplicaJournalContract(
  adapterName: string,
  createJournal: () => Promise<ReplicaJournalUnderTest>,
): void {
  describe(`${adapterName} — ReplicaJournal contract`, () => {
    let underTest: ReplicaJournalUnderTest;
    let journal: ReplicaJournal;

    beforeEach(async () => {
      underTest = await createJournal();
      journal = underTest.journal;
    });

    afterEach(async () => {
      await underTest.dispose?.();
    });

    it('creates a well-formed replica id on first use and keeps it', async () => {
      const replicaId = await journal.getReplicaId();
      expect(isIdString(replicaId)).toBe(true);
      expect(await journal.getReplicaId()).toBe(replicaId);
      const concurrent = await Promise.all([journal.getReplicaId(), journal.getReplicaId()]);
      expect(concurrent).toEqual([replicaId, replicaId]);
    });

    it('starts with no segments', async () => {
      expect(await journal.listSegments('index')).toEqual([]);
    });

    it('lists the segments of one directory in creation order, whatever their timestamps', async () => {
      await journal.recordSegmentCreated(openSegment('pages/abc/c.ilog', 300));
      await journal.recordSegmentCreated(openSegment('index/x.ilog', 200));
      await journal.recordSegmentCreated(openSegment('pages/abc/a.ilog', 100));
      await journal.recordSegmentCreated(openSegment('pages/abc/b.isnap', 100));

      expect(await journal.listSegments('pages/abc')).toEqual([
        openSegment('pages/abc/c.ilog', 300),
        openSegment('pages/abc/a.ilog', 100),
        openSegment('pages/abc/b.isnap', 100),
      ]);
      expect(await journal.listSegments('index')).toEqual([openSegment('index/x.ilog', 200)]);
    });

    it('matches directories exactly, not by prefix', async () => {
      await journal.recordSegmentCreated(openSegment('pages/abc/a.ilog'));
      await journal.recordSegmentCreated(openSegment('pages/abcd/a.ilog'));
      expect(await journal.listSegments('pages/abc')).toHaveLength(1);
      expect(await journal.listSegments('pages')).toEqual([]);
      expect(await journal.listSegments('pages/ab')).toEqual([]);
    });

    it('keeps one entry, in its original position, when a path is recorded twice', async () => {
      await journal.recordSegmentCreated(openSegment('index/a.ilog', 1));
      await journal.recordSegmentCreated(openSegment('index/b.ilog', 2));
      await journal.recordSegmentCreated({ ...openSegment('index/a.ilog', 3), isClosed: true });
      expect(await journal.listSegments('index')).toEqual([
        { ...openSegment('index/a.ilog', 3), isClosed: true },
        openSegment('index/b.ilog', 2),
      ]);
    });

    it('marks one segment closed and ignores an unknown path', async () => {
      await journal.recordSegmentCreated(openSegment('index/a.ilog'));
      await journal.recordSegmentCreated(openSegment('index/b.ilog'));
      await journal.markSegmentClosed('index/a.ilog');
      await journal.markSegmentClosed('index/unknown.ilog');
      expect(await journal.listSegments('index')).toEqual([
        { ...openSegment('index/a.ilog'), isClosed: true },
        openSegment('index/b.ilog'),
      ]);
    });

    it('marks segments superseded with the given time, and a later mark replaces it', async () => {
      await journal.recordSegmentCreated(openSegment('index/a.ilog'));
      await journal.recordSegmentCreated(openSegment('index/b.ilog'));
      await journal.recordSegmentCreated(openSegment('index/c.ilog'));
      await journal.markSegmentsSuperseded(
        ['index/a.ilog', 'index/b.ilog', 'index/zz.ilog'],
        5_000,
      );
      await journal.markSegmentsSuperseded(['index/b.ilog'], 9_000);
      await journal.markSegmentsSuperseded([], 10_000);

      const segments = await journal.listSegments('index');
      expect(segments.map((segment) => segment.supersededAtMs)).toEqual([5_000, 9_000, null]);
      expect(segments).toHaveLength(3);
    });

    it('forgets segments', async () => {
      await journal.recordSegmentCreated(openSegment('index/a.ilog'));
      await journal.recordSegmentCreated(openSegment('index/b.ilog'));
      await journal.forgetSegments(['index/a.ilog', 'index/unknown.ilog']);
      expect(await journal.listSegments('index')).toEqual([openSegment('index/b.ilog')]);
      await journal.forgetSegments([]);
      expect(await journal.listSegments('index')).toHaveLength(1);
    });

    it('never returns objects that alias its own state', async () => {
      const entry = { ...openSegment('index/a.ilog') };
      await journal.recordSegmentCreated(entry);
      (entry as { isClosed: boolean }).isClosed = true;
      const [listed] = await journal.listSegments('index');
      expect(listed?.isClosed).toBe(false);
      (listed as { isClosed: boolean }).isClosed = true;
      expect((await journal.listSegments('index'))[0]?.isClosed).toBe(false);
    });
  });
}
