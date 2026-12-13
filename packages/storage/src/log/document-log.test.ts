import type { ReplicaId } from '@inkleaf/core';
import { parseReplicaId } from '@inkleaf/core';
import { beforeEach, describe, expect, it } from 'vitest';
import { concatBytes } from '../file-system/file-system-paths';
import { MemoryFileSystem } from '../file-system/memory-file-system';
import type { NotebookFileSystem } from '../file-system/notebook-file-system';
import { NotebookStorageError } from '../file-system/notebook-file-system';
import { MemoryReplicaJournal } from '../journal/memory-replica-journal';
import { fileNameOfPath, parseSegmentFileName } from '../layout';
import { CountingFileSystem } from '../testing/counting-file-system';
import { GrowOnlySetDocument } from '../testing/grow-only-set-document';
import { interceptCalls } from '../testing/intercept-calls';
import { loadSetDocument } from '../testing/log-test-support';
import { ManualTimers } from '../testing/manual-timers';
import type { DocumentLogOptions, LogStatus } from './document-log';
import { DocumentLog, ReadOnlyDocumentError } from './document-log';
import {
  createSegmentDecoderState,
  decodeSegment,
  encodeRecord,
  encodeRequiresRecord,
  encodeSealRecord,
  encodeSegmentHeader,
  encodeUpdateRecord,
  RECORD_TYPE_SEAL,
  RECORD_TYPE_UPDATE,
} from './segment-codec';

const DIRECTORY = 'pages/0123456789abcdef';
const REPLICA_A = parseReplicaId('aaaaaaaaaaaaaaaa');
const REPLICA_B = parseReplicaId('bbbbbbbbbbbbbbbb');

const text = (value: string): Uint8Array => new TextEncoder().encode(value);
const textsOf = (batches: readonly (readonly Uint8Array[])[]): string[][] =>
  batches.map((batch) => batch.map((update) => new TextDecoder().decode(update)));

interface Harness {
  readonly fileSystem: MemoryFileSystem;
  readonly journal: MemoryReplicaJournal;
  readonly timers: ManualTimers;
  openLog(options?: DocumentLogOptions, fileSystem?: NotebookFileSystem): DocumentLog;
  segmentPaths(): Promise<string[]>;
  recordTypes(path: string): Promise<number[]>;
}

function createHarness(replicaId: ReplicaId = REPLICA_A): Harness {
  const fileSystem = new MemoryFileSystem();
  const journal = new MemoryReplicaJournal(replicaId);
  const timers = new ManualTimers();
  return {
    fileSystem,
    journal,
    timers,
    openLog: (options = {}, through = fileSystem) =>
      new DocumentLog(through, journal, DIRECTORY, {
        now: timers.now,
        scheduleTimeout: timers.scheduleTimeout,
        ...options,
      }),
    segmentPaths: async () =>
      (await fileSystem.list(`${DIRECTORY}/`)).map((entry) => entry.path).sort(),
    recordTypes: async (path) => {
      const bytes = (await fileSystem.read(path)) ?? new Uint8Array(0);
      return decodeSegment(bytes, createSegmentDecoderState()).records.map((record) => record.type);
    },
  };
}

/** Writes a segment as another replica would have, straight to the file system. */
async function writeForeignSegment(
  fileSystem: NotebookFileSystem,
  fileName: string,
  updates: readonly string[],
  isSealed = true,
): Promise<string> {
  const path = `${DIRECTORY}/${fileName}`;
  await fileSystem.append(
    path,
    concatBytes([
      encodeSegmentHeader(),
      ...updates.map((update) => encodeUpdateRecord(text(update))),
      ...(isSealed ? [encodeSealRecord()] : []),
    ]),
  );
  return path;
}

describe('DocumentLog: reading', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = createHarness();
  });

  it('treats an empty directory as a valid, empty, writable document', async () => {
    const log = harness.openLog();
    expect(await log.readAll()).toEqual([]);
    expect(await log.readNew()).toEqual([]);
    expect(log.status).toEqual({ state: 'saved' });
    expect(log.isReadOnly).toBe(false);
    expect(log.segmentProblems).toEqual([]);
    expect(await log.isCompactionDue()).toBe(false);

    log.append(text('first'));
    await log.close();
    expect(textsOf(await harness.openLog().readAll())).toEqual([['first']]);
  });

  it('rejects a directory that is not a document directory', () => {
    for (const directory of ['', 'pages', 'assets/ab', 'pages/short', `${DIRECTORY}/nested`]) {
      expect(
        () => new DocumentLog(harness.fileSystem, harness.journal, directory),
        directory,
      ).toThrow(RangeError);
    }
    expect(() => new DocumentLog(harness.fileSystem, harness.journal, 'index')).not.toThrow();
  });

  it('returns one batch per segment, ordered by replica id then segment number', async () => {
    await writeForeignSegment(harness.fileSystem, `${REPLICA_B}-000002-00000002.ilog`, ['b2']);
    await writeForeignSegment(harness.fileSystem, `${REPLICA_A}-000010-00000003.ilog`, ['a10']);
    await writeForeignSegment(harness.fileSystem, `${REPLICA_B}-000001-00000001.ilog`, [
      'b1',
      'b1x',
    ]);
    await writeForeignSegment(harness.fileSystem, `${REPLICA_A}-000002-00000004.ilog`, ['a2']);
    await writeForeignSegment(harness.fileSystem, `${REPLICA_A}-000002-00000005.ilog`, [
      'a2-clone',
    ]);
    await writeForeignSegment(harness.fileSystem, `${REPLICA_A}-000003-00000006.ilog`, []);

    expect(textsOf(await harness.openLog().readAll())).toEqual([
      ['a2'],
      ['a2-clone'],
      ['a10'],
      ['b1', 'b1x'],
      ['b2'],
    ]);
  });

  it('ignores files that are not segments, and files in nested directories', async () => {
    await writeForeignSegment(harness.fileSystem, `${REPLICA_B}-000001-00000001.ilog`, ['real']);
    await harness.fileSystem.append(`${DIRECTORY}/notes.txt`, text('hello'));
    await harness.fileSystem.append(
      `${DIRECTORY}/${REPLICA_B}-000001-00000001.ilog.bak`,
      text('x'),
    );
    await writeForeignSegment(harness.fileSystem, `nested/${REPLICA_B}-000001-00000002.ilog`, [
      'no',
    ]);
    expect(textsOf(await harness.openLog().readAll())).toEqual([['real']]);
  });

  it('reads only the new bytes of a file that grew, and nothing when nothing changed', async () => {
    const counting = new CountingFileSystem(harness.fileSystem);
    const grownPath = await writeForeignSegment(
      harness.fileSystem,
      `${REPLICA_B}-000001-00000001.ilog`,
      ['one', 'two'],
      false,
    );
    await writeForeignSegment(harness.fileSystem, `${REPLICA_B}-000002-00000002.ilog`, ['other']);
    const log = harness.openLog({}, counting);
    expect(textsOf(await log.readAll())).toEqual([['one', 'two'], ['other']]);

    counting.resetCounts();
    expect(await log.readNew()).toEqual([]);
    expect(counting).toMatchObject({ listCount: 1, readCount: 0, bytesRead: 0 });

    const tail = concatBytes([encodeUpdateRecord(text('three')), encodeUpdateRecord(text('four'))]);
    await harness.fileSystem.append(grownPath, tail);
    counting.resetCounts();
    expect(textsOf(await log.readNew())).toEqual([['three', 'four']]);
    expect(counting.readPaths).toEqual([grownPath]);
    expect(counting.bytesRead).toBe(tail.length);

    counting.resetCounts();
    expect(await log.readNew()).toEqual([]);
    expect(counting.bytesRead).toBe(0);
  });

  it('reads a segment that appeared since the last read, in full', async () => {
    const log = harness.openLog();
    expect(await log.readAll()).toEqual([]);
    await writeForeignSegment(harness.fileSystem, `${REPLICA_B}-000001-00000001.ilog`, ['new']);
    expect(textsOf(await log.readNew())).toEqual([['new']]);
    expect(await log.readNew()).toEqual([]);
  });

  it('behaves like readAll when readNew is the first read', async () => {
    await writeForeignSegment(harness.fileSystem, `${REPLICA_B}-000001-00000001.ilog`, ['x']);
    expect(textsOf(await harness.openLog().readNew())).toEqual([['x']]);
  });

  it('reads everything again on a later readAll', async () => {
    await writeForeignSegment(harness.fileSystem, `${REPLICA_B}-000001-00000001.ilog`, ['x']);
    const log = harness.openLog();
    await log.readAll();
    expect(textsOf(await log.readAll())).toEqual([['x']]);
  });

  it('does not read back what this session wrote itself', async () => {
    const counting = new CountingFileSystem(harness.fileSystem);
    const log = harness.openLog({}, counting);
    await log.readAll();
    log.append(text('mine'));
    await log.flush();
    log.append(text('mine too'));
    await log.flush();

    counting.resetCounts();
    expect(await log.readNew()).toEqual([]);
    expect(counting.bytesRead).toBe(0);
    // A full read still includes it.
    expect(textsOf(await log.readAll())).toEqual([['mine', 'mine too']]);
  });

  it('holds back a record that is still arriving and delivers it once, when complete', async () => {
    const path = `${DIRECTORY}/${REPLICA_B}-000001-00000001.ilog`;
    const whole = concatBytes([
      encodeSegmentHeader(),
      encodeUpdateRecord(text('complete')),
      encodeUpdateRecord(text('arrives in two pieces')),
    ]);
    await harness.fileSystem.append(path, whole.subarray(0, whole.length - 9));
    const log = harness.openLog();

    expect(textsOf(await log.readAll())).toEqual([['complete']]);
    expect(log.segmentProblems).toEqual([
      { path, problem: expect.objectContaining({ kind: 'torn-tail' }) },
    ]);
    expect(await log.readNew()).toEqual([]);

    await harness.fileSystem.append(path, whole.subarray(whole.length - 9));
    expect(textsOf(await log.readNew())).toEqual([['arrives in two pieces']]);
    expect(log.segmentProblems).toEqual([]);
    expect(await log.readNew()).toEqual([]);
  });

  it('reports corruption and still uses the readable prefix and every other segment', async () => {
    const damagedPath = await writeForeignSegment(
      harness.fileSystem,
      `${REPLICA_B}-000001-00000001.ilog`,
      ['good', 'damaged', 'unreachable'],
    );
    await writeForeignSegment(harness.fileSystem, `${REPLICA_B}-000002-00000002.ilog`, ['fine']);
    const bytes = (await harness.fileSystem.read(damagedPath)) as Uint8Array;
    const damagedOffset = 8 + encodeUpdateRecord(text('good')).length;
    bytes[damagedOffset + 3] = (bytes[damagedOffset + 3] ?? 0) ^ 0xff;
    await harness.fileSystem.writeAtomic(damagedPath, bytes);

    const log = harness.openLog();
    expect(textsOf(await log.readAll())).toEqual([['good'], ['fine']]);
    expect(log.segmentProblems).toEqual([
      {
        path: damagedPath,
        problem: { kind: 'corruption', offset: damagedOffset, fileSize: bytes.length },
      },
    ]);
    expect(log.isReadOnly).toBe(false);
  });

  it('skips records of unknown type', async () => {
    const path = `${DIRECTORY}/${REPLICA_B}-000001-00000001.ilog`;
    await harness.fileSystem.append(
      path,
      concatBytes([
        encodeSegmentHeader(),
        encodeUpdateRecord(text('before')),
        encodeRecord(0x55, text('from the future')),
        encodeUpdateRecord(text('after')),
      ]),
    );
    const log = harness.openLog();
    expect(textsOf(await log.readAll())).toEqual([['before', 'after']]);
    expect(log.isReadOnly).toBe(false);
  });

  it('surfaces a failing file system as NotebookStorageError', async () => {
    const failing = interceptCalls<NotebookFileSystem>(harness.fileSystem, (methodName) => {
      if (methodName === 'list') {
        throw new DOMException('gone', 'NotAllowedError');
      }
    });
    const log = harness.openLog({}, failing);
    const rejection = await log.readAll().catch((error: unknown) => error);
    expect(rejection).toBeInstanceOf(NotebookStorageError);
    expect(rejection).toMatchObject({ reason: 'permission-required' });
  });
});

describe('DocumentLog: a document that needs a newer reader', () => {
  it.each([
    [
      'a REQUIRES record naming an unknown feature',
      concatBytes([
        encodeSegmentHeader(),
        encodeRequiresRecord([42]),
        encodeUpdateRecord(text('needs feature 42')),
      ]),
    ],
    [
      'a newer header version',
      concatBytes([
        Uint8Array.of(0x49, 0x4c, 0x4f, 0x47, 2, 0, 0, 0),
        encodeUpdateRecord(text('version 2')),
      ]),
    ],
    [
      'non-zero header flags',
      concatBytes([
        Uint8Array.of(0x49, 0x4c, 0x4f, 0x47, 1, 1, 0, 0),
        encodeUpdateRecord(text('flagged')),
      ]),
    ],
  ])('becomes read-only, without failing, on %s', async (_name, unsupportedBytes) => {
    const harness = createHarness();
    await writeForeignSegment(harness.fileSystem, `${REPLICA_B}-000001-00000001.ilog`, [
      'readable',
    ]);
    await harness.fileSystem.append(
      `${DIRECTORY}/${REPLICA_B}-000002-00000002.ilog`,
      unsupportedBytes,
    );
    const log = harness.openLog();

    expect(textsOf(await log.readAll())).toEqual([['readable']]);
    expect(log.isReadOnly).toBe(true);
    expect(log.segmentProblems).toEqual([]);
    expect(() => log.append(text('edit'))).toThrow(ReadOnlyDocumentError);
    expect(await log.compact(new GrowOnlySetDocument('a'))).toEqual({
      status: 'skipped',
      reason: 'read-only',
    });
    expect(await log.pruneSuperseded()).toEqual([]);
    expect(await log.isCompactionDue()).toBe(false);
    await log.close();
    expect(await harness.segmentPaths()).toHaveLength(2);
  });

  it('writes nothing once it turns read-only, even what was already buffered', async () => {
    const harness = createHarness();
    const log = harness.openLog();
    await log.readAll();
    log.append(text('buffered just before'));
    await harness.fileSystem.append(
      `${DIRECTORY}/${REPLICA_B}-000001-00000001.ilog`,
      concatBytes([encodeSegmentHeader(), encodeRequiresRecord([42])]),
    );
    await log.readNew();

    expect(log.isReadOnly).toBe(true);
    await expect(log.flush()).rejects.toBeInstanceOf(ReadOnlyDocumentError);
    await harness.timers.advance(60_000);
    expect(log.status).toEqual({ state: 'pending' });
    expect(await harness.segmentPaths()).toHaveLength(1);
    await log.close();
    expect(await harness.segmentPaths()).toHaveLength(1);
  });
});

describe('DocumentLog: writing', () => {
  let harness: Harness;

  beforeEach(() => {
    harness = createHarness();
  });

  it('buffers updates and writes them as one append after the flush delay', async () => {
    const counting = new CountingFileSystem(harness.fileSystem);
    const log = harness.openLog({}, counting);
    const statuses: LogStatus[] = [];
    log.onStatusChange((status) => statuses.push(status));

    log.append(text('one'));
    log.append(text('two'));
    await harness.timers.advance(399);
    log.append(text('three'));
    expect(log.status).toEqual({ state: 'pending' });
    expect(await harness.segmentPaths()).toEqual([]);

    await harness.timers.advance(1);
    expect(log.status).toEqual({ state: 'saved' });
    expect(statuses).toEqual([{ state: 'pending' }, { state: 'saved' }]);
    expect(counting.appendCount).toBe(1);
    expect(harness.timers.pendingCount).toBe(0);
    expect(textsOf(await harness.openLog().readAll())).toEqual([['one', 'two', 'three']]);
  });

  it('names its segment after the replica, a number and a random nonce', async () => {
    const log = harness.openLog();
    log.append(text('x'));
    await log.flush();
    const [path] = await harness.segmentPaths();
    expect(parseSegmentFileName(fileNameOfPath(path ?? ''))).toMatchObject({
      replicaId: REPLICA_A,
      segmentNumber: 1,
      kind: 'log',
    });
    expect(await harness.recordTypes(path ?? '')).toEqual([RECORD_TYPE_UPDATE]);
  });

  it('merges the updates of one flush into one record when given a merge function', async () => {
    const log = harness.openLog({
      mergeUpdates: (updates) =>
        text(updates.map((update) => new TextDecoder().decode(update)).join('+')),
    });
    log.append(text('a'));
    log.append(text('b'));
    log.append(text('c'));
    await log.flush();
    log.append(text('d'));
    await log.flush();
    expect(textsOf(await harness.openLog().readAll())).toEqual([['a+b+c', 'd']]);
  });

  it('falls back to one record per update when the merge function throws', async () => {
    const log = harness.openLog({
      mergeUpdates: () => {
        throw new Error('cannot merge');
      },
    });
    log.append(text('a'));
    log.append(text('b'));
    await log.flush();
    expect(textsOf(await harness.openLog().readAll())).toEqual([['a', 'b']]);
    expect(log.status).toEqual({ state: 'saved' });
  });

  it('journals a segment before creating its file', async () => {
    const journalledAtCreation: boolean[] = [];
    const observed = interceptCalls<NotebookFileSystem>(
      harness.fileSystem,
      async (methodName, parameters) => {
        if (methodName === 'append') {
          const path = parameters[0] as string;
          const isNewFile = (await harness.fileSystem.read(path)) === null;
          if (isNewFile) {
            const journalled = await harness.journal.listSegments(DIRECTORY);
            journalledAtCreation.push(journalled.some((entry) => entry.path === path));
          }
        }
      },
    );
    const log = harness.openLog({ segmentTargetBytes: 1 }, observed);
    log.append(text('first segment'));
    await log.flush();
    log.append(text('second segment'));
    await log.flush();
    expect(journalledAtCreation).toEqual([true, true]);
    expect(await harness.journal.listSegments(DIRECTORY)).toEqual([
      expect.objectContaining({ isClosed: true, createdAtMs: harness.timers.now() }),
      expect.objectContaining({ isClosed: true }),
    ]);
  });

  it('seals a segment that has reached the target size and continues in a new one', async () => {
    const log = harness.openLog({ segmentTargetBytes: 64 });
    log.append(text('small'));
    await log.flush();
    expect(await harness.segmentPaths()).toHaveLength(1);
    expect((await harness.journal.listSegments(DIRECTORY))[0]?.isClosed).toBe(false);

    log.append(new Uint8Array(500).fill(7));
    await log.flush();
    const [firstPath] = await harness.segmentPaths();
    expect(await harness.recordTypes(firstPath ?? '')).toEqual([
      RECORD_TYPE_UPDATE,
      RECORD_TYPE_UPDATE,
      RECORD_TYPE_SEAL,
    ]);
    expect((await harness.journal.listSegments(DIRECTORY))[0]?.isClosed).toBe(true);

    log.append(text('next'));
    await log.flush();
    const paths = await harness.segmentPaths();
    expect(paths.map((path) => parseSegmentFileName(fileNameOfPath(path))?.segmentNumber)).toEqual([
      1, 2,
    ]);
    expect(textsOf(await harness.openLog().readAll())).toHaveLength(2);
  });

  it('puts a single oversized update in one record of one segment', async () => {
    const log = harness.openLog({ segmentTargetBytes: 100 });
    const oversized = new Uint8Array(10_000).fill(3);
    log.append(oversized);
    await log.flush();
    const [path] = await harness.segmentPaths();
    expect(await harness.recordTypes(path ?? '')).toEqual([RECORD_TYPE_UPDATE, RECORD_TYPE_SEAL]);
    expect(await harness.openLog().readAll()).toEqual([[oversized]]);
  });

  it('never appends to a file from an earlier session', async () => {
    const first = harness.openLog();
    first.append(text('session one'));
    await first.flush();
    first.destroy();
    const [firstPath] = await harness.segmentPaths();
    const sizeAfterFirstSession = (await harness.fileSystem.read(firstPath ?? ''))?.length;

    await harness.journal.closeOpenSegments();
    const second = harness.openLog();
    second.append(text('session two'));
    await second.close();

    const paths = await harness.segmentPaths();
    expect(paths).toHaveLength(2);
    expect((await harness.fileSystem.read(firstPath ?? ''))?.length).toBe(sizeAfterFirstSession);
    expect(paths.map((path) => parseSegmentFileName(fileNameOfPath(path))?.segmentNumber)).toEqual([
      1, 2,
    ]);
  });

  it('never follows a torn tail with valid records', async () => {
    const crashed = harness.openLog();
    crashed.append(text('written before the crash'));
    await crashed.flush();
    crashed.destroy();
    const [crashedPath] = await harness.segmentPaths();
    // The crash cut a record short.
    const torn = encodeUpdateRecord(text('half written')).subarray(0, 7);
    await harness.fileSystem.append(crashedPath ?? '', torn);
    const crashedBytes = await harness.fileSystem.read(crashedPath ?? '');

    await harness.journal.closeOpenSegments();
    const next = harness.openLog();
    expect(textsOf(await next.readAll())).toEqual([['written before the crash']]);
    next.append(text('written after the crash'));
    await next.close();

    expect(await harness.fileSystem.read(crashedPath ?? '')).toEqual(crashedBytes);
    const reader = harness.openLog();
    expect(textsOf(await reader.readAll())).toEqual([
      ['written before the crash'],
      ['written after the crash'],
    ]);
    expect(reader.segmentProblems).toEqual([
      { path: crashedPath, problem: expect.objectContaining({ kind: 'torn-tail' }) },
    ]);
  });

  it('uses a segment number above any it finds on disk or in the journal', async () => {
    await writeForeignSegment(harness.fileSystem, `${REPLICA_A}-000041-00000001.ilog`, ['old']);
    await harness.journal.recordSegmentCreated({
      path: `${DIRECTORY}/${REPLICA_A}-000057-00000002.ilog`,
      createdAtMs: 0,
      isClosed: true,
      supersededAtMs: null,
    });
    const log = harness.openLog();
    log.append(text('x'));
    await log.close();
    const numbers = (await harness.segmentPaths()).map(
      (path) => parseSegmentFileName(fileNameOfPath(path))?.segmentNumber,
    );
    expect(numbers).toEqual([41, 58]);
  });

  it('flushes, seals and closes its segment on close, and refuses work afterwards', async () => {
    const log = harness.openLog();
    log.append(text('last words'));
    await log.close();
    await log.close();

    const [path] = await harness.segmentPaths();
    expect(await harness.recordTypes(path ?? '')).toEqual([RECORD_TYPE_UPDATE, RECORD_TYPE_SEAL]);
    expect(await harness.journal.listSegments(DIRECTORY)).toEqual([
      expect.objectContaining({ path, isClosed: true }),
    ]);
    expect(harness.timers.pendingCount).toBe(0);
    expect(() => log.append(text('too late'))).toThrow();
    expect(() => log.flush()).toThrow();
  });

  it('creates no file for a session that wrote nothing', async () => {
    const log = harness.openLog();
    await log.readAll();
    await log.flush();
    await log.close();
    expect(await harness.segmentPaths()).toEqual([]);
    expect(await harness.journal.listSegments(DIRECTORY)).toEqual([]);
  });

  it('writes an update appended during a flush in the next flush', async () => {
    let log: DocumentLog | null = null;
    let hasAppendedDuringFlush = false;
    const reentrant = interceptCalls<NotebookFileSystem>(harness.fileSystem, (methodName) => {
      if (methodName === 'append' && !hasAppendedDuringFlush) {
        hasAppendedDuringFlush = true;
        log?.append(text('during'));
      }
    });
    log = harness.openLog({}, reentrant);
    log.append(text('before'));
    await log.flush();
    expect(log.status).toEqual({ state: 'pending' });
    expect(textsOf(await harness.openLog().readAll())).toEqual([['before']]);

    await harness.timers.advance(400);
    expect(log.status).toEqual({ state: 'saved' });
    expect(textsOf(await harness.openLog().readAll())).toEqual([['before', 'during']]);
  });

  it('stops notifying a listener that unsubscribed', async () => {
    const log = harness.openLog();
    const statuses: LogStatus[] = [];
    const unsubscribe = log.onStatusChange((status) => statuses.push(status));
    log.append(text('a'));
    unsubscribe();
    await log.flush();
    expect(statuses).toEqual([{ state: 'pending' }]);
  });

  it('rejects an update too large for one record', () => {
    const log = harness.openLog();
    const oversized = { length: 64 * 1024 * 1024 + 1 } as Uint8Array;
    expect(() => log.append(oversized)).toThrow(RangeError);
    expect(log.status).toEqual({ state: 'saved' });
  });

  it('drops buffered updates and stops timers on destroy', async () => {
    const log = harness.openLog();
    log.append(text('never written'));
    log.destroy();
    await harness.timers.advance(10_000);
    expect(harness.timers.pendingCount).toBe(0);
    expect(await harness.segmentPaths()).toEqual([]);
  });
});

describe('DocumentLog: a failing file system', () => {
  let harness: Harness;
  let failure: Error | null;
  /** Bytes of the failing append that reach the disk before it fails. */
  let partialBytes: number;
  let failing: NotebookFileSystem;

  beforeEach(() => {
    harness = createHarness();
    failure = null;
    partialBytes = 0;
    failing = interceptCalls<NotebookFileSystem>(
      harness.fileSystem,
      async (methodName, parameters) => {
        if (methodName !== 'append' || failure === null) {
          return;
        }
        if (partialBytes > 0) {
          const [path, bytes] = parameters as [string, Uint8Array];
          await harness.fileSystem.append(path, bytes.subarray(0, partialBytes));
        }
        throw failure;
      },
    );
  });

  it('keeps the buffer, reports failed, and retries with capped back-off until it succeeds', async () => {
    const log = harness.openLog({}, failing);
    const statuses: LogStatus[] = [];
    log.onStatusChange((status) => statuses.push(status));
    failure = new NotebookStorageError('quota-exceeded', 'full');

    log.append(text('one'));
    await harness.timers.advance(400);
    expect(log.status).toEqual({ state: 'failed', error: failure });

    const retryDelaysMs: (number | null)[] = [];
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const delayMs = harness.timers.nextDelayMs;
      retryDelaysMs.push(delayMs);
      log.append(text(`while failing ${attempt}`));
      await harness.timers.advance(delayMs ?? 0);
      expect(log.status.state).toBe('failed');
    }
    expect(retryDelaysMs).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000]);
    expect(await harness.segmentPaths()).toEqual([]);

    failure = null;
    await harness.timers.advance(30_000);
    expect(log.status).toEqual({ state: 'saved' });
    expect(statuses.map((status) => status.state)).toEqual(['pending', 'failed', 'saved']);
    expect(harness.timers.pendingCount).toBe(0);
    expect(textsOf(await harness.openLog().readAll())).toEqual([
      ['one', ...Array.from({ length: 8 }, (_, attempt) => `while failing ${attempt}`)],
    ]);
    // The segment that could not be created is the one that was finally written: no entry leaks.
    expect(await harness.journal.listSegments(DIRECTORY)).toHaveLength(1);

    // The back-off starts over after a success.
    failure = new NotebookStorageError('unavailable', 'again');
    log.append(text('later'));
    await harness.timers.advance(400);
    expect(harness.timers.nextDelayMs).toBe(1_000);
  });

  it('rejects flush() with the storage error and keeps the updates for the retry', async () => {
    const log = harness.openLog({}, failing);
    failure = new NotebookStorageError('permission-required', 'folder access lapsed');
    log.append(text('kept'));
    await expect(log.flush()).rejects.toBe(failure);
    expect(log.status).toEqual({ state: 'failed', error: failure });

    failure = null;
    await log.flush();
    expect(log.status).toEqual({ state: 'saved' });
    expect(textsOf(await harness.openLog().readAll())).toEqual([['kept']]);
    expect(harness.timers.pendingCount).toBe(0);
  });

  it('wraps an unexpected error as an unavailable NotebookStorageError with its cause', async () => {
    const log = harness.openLog({}, failing);
    failure = new Error('something odd');
    log.append(text('x'));
    const rejection = await log.flush().catch((error: unknown) => error);
    expect(rejection).toBeInstanceOf(NotebookStorageError);
    expect(rejection).toMatchObject({ reason: 'unavailable', cause: failure });
  });

  it('starts a new segment after a failed append left part of a record behind', async () => {
    const log = harness.openLog({}, failing);
    log.append(text('safely written'));
    await log.flush();
    const [firstPath] = await harness.segmentPaths();

    failure = new NotebookStorageError('unavailable', 'connection lost mid-write');
    partialBytes = 5;
    log.append(text('torn on the first attempt'));
    await expect(log.flush()).rejects.toBe(failure);
    const tornBytes = await harness.fileSystem.read(firstPath ?? '');

    failure = null;
    partialBytes = 0;
    await harness.timers.advance(1_000);
    expect(log.status).toEqual({ state: 'saved' });

    // The torn file was left exactly as the failure left it; the retry went to a new segment.
    expect(await harness.fileSystem.read(firstPath ?? '')).toEqual(tornBytes);
    expect(await harness.segmentPaths()).toHaveLength(2);
    expect(await harness.journal.listSegments(DIRECTORY)).toEqual([
      expect.objectContaining({ path: firstPath, isClosed: true }),
      expect.objectContaining({ isClosed: false }),
    ]);
    const reader = harness.openLog();
    expect(textsOf(await reader.readAll())).toEqual([
      ['safely written'],
      ['torn on the first attempt'],
    ]);
    expect(reader.segmentProblems).toEqual([
      { path: firstPath, problem: expect.objectContaining({ kind: 'torn-tail' }) },
    ]);
  });

  it('starts a new segment when even the first write of a segment was torn', async () => {
    const log = harness.openLog({}, failing);
    failure = new NotebookStorageError('unavailable', 'torn header');
    partialBytes = 3;
    log.append(text('x'));
    await expect(log.flush()).rejects.toBe(failure);
    failure = null;
    partialBytes = 0;
    await log.flush();
    expect(await harness.segmentPaths()).toHaveLength(2);
    expect(textsOf(await harness.openLog().readAll())).toEqual([['x']]);
  });

  it('leaves the log open when close cannot flush, and closes once storage is back', async () => {
    const log = harness.openLog({}, failing);
    failure = new NotebookStorageError('quota-exceeded', 'full');
    log.append(text('must not be lost'));
    await expect(log.close()).rejects.toBe(failure);
    expect(log.status.state).toBe('failed');
    log.append(text('still accepting'));

    failure = null;
    await log.close();
    expect(textsOf(await harness.openLog().readAll())).toEqual([
      ['must not be lost', 'still accepting'],
    ]);
    expect(harness.timers.pendingCount).toBe(0);
  });

  it('reports a failing journal the same way and recovers', async () => {
    let journalFailure: Error | null = new DOMException('quota', 'QuotaExceededError');
    const failingJournal = interceptCalls(harness.journal, (methodName) => {
      if (methodName === 'recordSegmentCreated' && journalFailure !== null) {
        throw journalFailure;
      }
    });
    const log = new DocumentLog(harness.fileSystem, failingJournal, DIRECTORY, {
      now: harness.timers.now,
      scheduleTimeout: harness.timers.scheduleTimeout,
    });
    log.append(text('x'));
    await expect(log.flush()).rejects.toMatchObject({ reason: 'quota-exceeded' });
    // No file may exist that the journal does not know about.
    expect(await harness.segmentPaths()).toEqual([]);

    journalFailure = null;
    await harness.timers.advance(1_000);
    expect(log.status).toEqual({ state: 'saved' });
    expect(await harness.segmentPaths()).toHaveLength(1);
  });
});

describe('DocumentLog: with a document', () => {
  it('persists what a document produces and restores it in a later session', async () => {
    const harness = createHarness();
    const document = new GrowOnlySetDocument('author-1');
    const log = harness.openLog();
    document.onLocalUpdate((update) => log.append(update));
    document.add('ink');
    document.add('text');
    document.remove('author-1', 0);
    await log.close();

    const restored = await loadSetDocument(harness.fileSystem, DIRECTORY);
    expect(restored.values()).toEqual(['text']);
    expect(restored.equals(document)).toBe(true);
  });
});
