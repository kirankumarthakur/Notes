import type { PageId } from '@inkleaf/core';
import type { NotebookFileSystem } from '@inkleaf/storage';
import {
  assetPath,
  encodeNotebookManifest,
  hashAsset,
  MANIFEST_PATH,
  MemoryFileSystem,
  NotebookStorageError,
} from '@inkleaf/storage';
import { interceptCalls } from '@inkleaf/storage/testing';
import { describe, expect, it } from 'vitest';
import { MemoryRemoteStore } from './memory-remote-store';
import {
  RemoteRejectedError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
} from './remote-store';
import type { SyncProgress, SyncReport } from './sync-engine';
import { SyncEngine, SyncFailedError } from './sync-engine';
import type { RemoteCall, RemoteFault } from './testing/faulty-remote-store';
import { FaultyRemoteStore } from './testing/faulty-remote-store';
import {
  fillerBytes,
  FIXTURE_PAGE_DIRECTORY,
  FIXTURE_PAGE_ID,
  fixtureSegmentPath,
  logSegmentBytes,
  OTHER_FIXTURE_REPLICA_ID,
  snapshotSegmentBytes,
} from './testing/segment-fixtures';

const INDEX_LOG = fixtureSegmentPath('index', 1);
const PAGE_LOG = fixtureSegmentPath(FIXTURE_PAGE_DIRECTORY, 1);
const PAGE_LOG_2 = fixtureSegmentPath(FIXTURE_PAGE_DIRECTORY, 2);
const PAGE_SNAPSHOT = fixtureSegmentPath(FIXTURE_PAGE_DIRECTORY, 3, 'snapshot');
const OTHER_PAGE_ID = 'qqqqqqqqqqqqqqqq';
const OTHER_PAGE_LOG = fixtureSegmentPath(`pages/${OTHER_PAGE_ID}`, 1);

const MANIFEST_BYTES = encodeNotebookManifest({
  format: 'inkleaf-notebook',
  formatVersion: 1,
  notebookId: 'nnnnnnnnnnnnnnnn' as never,
  createdAt: '2026-12-13T10:00:00.000Z',
  encryption: null,
});

interface Harness {
  readonly local: MemoryFileSystem;
  readonly remoteFiles: MemoryFileSystem;
  readonly remote: FaultyRemoteStore;
  readonly engine: SyncEngine;
  readonly progress: SyncProgress[];
}

function createHarness(
  options: {
    decideFault?: (call: RemoteCall) => RemoteFault | null;
    chunkBytes?: number;
    concurrency?: number;
    local?: NotebookFileSystem;
  } = {},
): Harness {
  const local = new MemoryFileSystem();
  const memoryRemote = new MemoryRemoteStore();
  const remote = new FaultyRemoteStore(memoryRemote, options.decideFault);
  const progress: SyncProgress[] = [];
  const engine = new SyncEngine({
    local: options.local ?? local,
    remote,
    onProgress: (update) => progress.push(update),
    ...(options.chunkBytes === undefined ? {} : { chunkBytes: options.chunkBytes }),
    ...(options.concurrency === undefined ? {} : { concurrency: options.concurrency }),
  });
  return { local, remoteFiles: memoryRemote.fileSystem, remote, engine, progress };
}

async function filesOf(fileSystem: NotebookFileSystem): Promise<Record<string, number>> {
  const entries = await fileSystem.list('');
  return Object.fromEntries(
    entries.map((entry) => [entry.path, entry.size] as const).sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

async function expectSameFiles(harness: Harness): Promise<void> {
  const localFiles = await filesOf(harness.local);
  expect(await filesOf(harness.remoteFiles)).toEqual(localFiles);
  for (const path of Object.keys(localFiles)) {
    expect(await harness.remoteFiles.read(path)).toEqual(await harness.local.read(path));
  }
}

const callsOf = (harness: Harness, ...methods: RemoteCall['method'][]): RemoteCall[] =>
  harness.remote.calls.filter((call) => methods.includes(call.method));

async function syncExpectingFailure(
  engine: SyncEngine,
  options?: Parameters<SyncEngine['syncOnce']>[0],
): Promise<SyncFailedError> {
  const failure = await engine.syncOnce(options).then(
    () => null,
    (error: unknown) => error,
  );
  expect(failure).toBeInstanceOf(SyncFailedError);
  return failure as SyncFailedError;
}

const EMPTY_REPORT: SyncReport = {
  uploadedBytes: 0,
  downloadedBytes: 0,
  changedDirectories: [],
  removedLocalPaths: [],
  removedRemotePaths: [],
  problems: [],
};

describe('SyncEngine — bringing two stores level', () => {
  it('uploads a whole notebook to an empty remote, creating it first', async () => {
    const harness = createHarness();
    const asset = fillerBytes(3000, 9);
    const assetFilePath = assetPath(await hashAsset(asset));
    await harness.local.writeAtomic(MANIFEST_PATH, MANIFEST_BYTES);
    await harness.local.append(INDEX_LOG, logSegmentBytes(200));
    await harness.local.append(PAGE_LOG, logSegmentBytes(900, 1));
    await harness.local.writeAtomic(assetFilePath, asset);

    const report = await harness.engine.syncOnce();

    expect(harness.remote.calls[0]).toEqual({ method: 'ensureNotebook', path: null });
    await expectSameFiles(harness);
    expect(report).toEqual({ ...EMPTY_REPORT, uploadedBytes: harness.local.totalBytes });
  });

  it('downloads a whole notebook into an empty local folder and says what changed', async () => {
    const harness = createHarness();
    const asset = fillerBytes(3000, 9);
    const assetHash = await hashAsset(asset);
    await harness.remoteFiles.writeAtomic(MANIFEST_PATH, MANIFEST_BYTES);
    await harness.remoteFiles.append(INDEX_LOG, logSegmentBytes(200));
    await harness.remoteFiles.append(PAGE_LOG, logSegmentBytes(900, 1));
    await harness.remoteFiles.writeAtomic(assetPath(assetHash), asset);

    const report = await harness.engine.syncOnce();

    await expectSameFiles(harness);
    expect(report).toEqual({
      ...EMPTY_REPORT,
      downloadedBytes: harness.remoteFiles.totalBytes,
      changedDirectories: ['', `assets/${assetHash.slice(0, 2)}`, 'index', FIXTURE_PAGE_DIRECTORY],
    });
    expect(harness.local.totalBytes).toBe(harness.remoteFiles.totalBytes);
  });

  it('sends only the missing tail of a segment, in either direction', async () => {
    const harness = createHarness();
    const indexBytes = logSegmentBytes(500);
    const pageBytes = logSegmentBytes(700, 1);
    await harness.local.append(INDEX_LOG, indexBytes);
    await harness.remoteFiles.append(INDEX_LOG, indexBytes.slice(0, 480));
    await harness.local.append(PAGE_LOG, pageBytes.slice(0, 100));
    await harness.remoteFiles.append(PAGE_LOG, pageBytes);

    const report = await harness.engine.syncOnce();

    await expectSameFiles(harness);
    expect(report.uploadedBytes).toBe(indexBytes.length - 480);
    expect(report.downloadedBytes).toBe(pageBytes.length - 100);
    expect(report.changedDirectories).toEqual([FIXTURE_PAGE_DIRECTORY]);
    expect(callsOf(harness, 'append')).toEqual([
      { method: 'append', path: INDEX_LOG, offset: 480, byteCount: indexBytes.length - 480 },
    ]);
    expect(callsOf(harness, 'read')).toEqual([
      { method: 'read', path: PAGE_LOG, offset: 100, byteCount: pageBytes.length - 100 },
    ]);
  });

  it('costs one listing of each side when there is nothing to do', async () => {
    const harness = createHarness();
    await harness.local.append(INDEX_LOG, logSegmentBytes(200));
    await harness.local.append(PAGE_SNAPSHOT, snapshotSegmentBytes([PAGE_LOG]));
    await harness.engine.syncOnce();
    harness.remote.calls.length = 0;
    const localCalls: string[] = [];
    const watchedLocal = interceptCalls(harness.local, (methodName) => {
      localCalls.push(methodName);
    });
    const idleEngine = new SyncEngine({ local: watchedLocal, remote: harness.remote });
    await idleEngine.syncOnce();
    localCalls.length = 0;
    harness.remote.calls.length = 0;

    expect(await idleEngine.syncOnce()).toEqual(EMPTY_REPORT);

    expect(harness.remote.calls).toEqual([{ method: 'list', path: null }]);
    expect(localCalls).toEqual(['list']);
  });

  it('leaves files the format does not define alone on both sides', async () => {
    const harness = createHarness();
    await harness.local.append('notes.txt', fillerBytes(10));
    await harness.local.append(`${FIXTURE_PAGE_DIRECTORY}/readme.md`, fillerBytes(10));
    await harness.remoteFiles.append('index/not-a-segment.ilog', fillerBytes(10));

    expect(await harness.engine.syncOnce()).toEqual(EMPTY_REPORT);

    expect(Object.keys(await filesOf(harness.local))).toEqual([
      'notes.txt',
      `${FIXTURE_PAGE_DIRECTORY}/readme.md`,
    ]);
    expect(Object.keys(await filesOf(harness.remoteFiles))).toEqual(['index/not-a-segment.ilog']);
  });
});

describe('SyncEngine — transfers', () => {
  it('moves a file in chunks of at most chunkBytes, each at its exact offset', async () => {
    const harness = createHarness({ chunkBytes: 100 });
    const uploaded = logSegmentBytes(330);
    const downloaded = logSegmentBytes(250, 1);
    await harness.local.append(INDEX_LOG, uploaded);
    await harness.remoteFiles.append(PAGE_LOG, downloaded);

    await harness.engine.syncOnce();

    await expectSameFiles(harness);
    const appends = callsOf(harness, 'append');
    expect(appends.map((call) => call.offset)).toEqual([0, 100, 200, 300]);
    expect(appends.every((call) => (call.byteCount ?? 0) <= 100)).toBe(true);
    const reads = callsOf(harness, 'read');
    expect(reads.map((call) => call.offset)).toEqual([0, 100, 200]);
    expect(reads.every((call) => (call.byteCount ?? 0) <= 100)).toBe(true);
  });

  it('transfers several files at once, but never more than the concurrency limit', async () => {
    const local = new MemoryFileSystem();
    let inFlight = 0;
    let maxInFlight = 0;
    const slowRemote = new MemoryRemoteStore();
    const remote = interceptCalls(slowRemote, async (methodName) => {
      if (methodName !== 'append') {
        return;
      }
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
    });
    for (let number = 1; number <= 12; number += 1) {
      const directory = `pages/${String(number).padStart(16, 'p')}`;
      await local.append(fixtureSegmentPath(directory, 1), logSegmentBytes(50, number));
    }
    const engine = new SyncEngine({ local, remote, concurrency: 3 });

    await engine.syncOnce();

    expect(maxInFlight).toBe(3);
    expect(await filesOf(slowRemote.fileSystem)).toEqual(await filesOf(local));
  });

  it('runs downloads, then snapshot uploads, other uploads, copies, and removals last', async () => {
    const harness = createHarness({ concurrency: 1 });
    const asset = fillerBytes(64, 3);
    const assetFilePath = assetPath(await hashAsset(asset));
    const remoteSnapshot = fixtureSegmentPath('index', 7, 'snapshot');
    // Sorts before the page's snapshot, and is sent after it all the same.
    const localIndexLog = fixtureSegmentPath('index', 2);
    await harness.local.append(PAGE_LOG, logSegmentBytes(40));
    await harness.local.append(localIndexLog, logSegmentBytes(40, 1));
    await harness.local.append(PAGE_SNAPSHOT, snapshotSegmentBytes([PAGE_LOG]));
    await harness.local.writeAtomic(assetFilePath, asset);
    await harness.local.append(OTHER_PAGE_LOG, logSegmentBytes(10));
    await harness.remoteFiles.append(PAGE_LOG, logSegmentBytes(40));
    await harness.remoteFiles.append(INDEX_LOG, logSegmentBytes(30, 2));
    await harness.remoteFiles.append(remoteSnapshot, snapshotSegmentBytes([]));
    await harness.remoteFiles.append(OTHER_PAGE_LOG, logSegmentBytes(10));

    await harness.engine.syncOnce({ deletedPageIds: [OTHER_PAGE_ID as PageId] });

    expect(
      harness.remote.calls
        .filter((call) => call.path !== null)
        .map((call) => `${call.method} ${call.path}`),
    ).toEqual([
      `read ${remoteSnapshot}`,
      `read ${INDEX_LOG}`,
      `append ${PAGE_SNAPSHOT}`,
      `append ${localIndexLog}`,
      `writeWhole ${assetFilePath}`,
      `remove ${PAGE_LOG}`,
      `remove ${OTHER_PAGE_LOG}`,
    ]);
  });

  it('reports progress that only grows and ends with everything transferred', async () => {
    const harness = createHarness({ chunkBytes: 64 });
    await harness.local.append(INDEX_LOG, logSegmentBytes(500));
    await harness.remoteFiles.append(PAGE_LOG, logSegmentBytes(300, 1));

    const report = await harness.engine.syncOnce();

    const transferred = harness.progress.map((update) => update.transferredBytes);
    expect(transferred).toEqual([...transferred].sort((left, right) => left - right));
    expect(harness.progress.every((update) => update.totalBytes >= update.transferredBytes)).toBe(
      true,
    );
    expect(harness.progress[0]).toEqual({
      transferredBytes: 0,
      totalBytes: report.uploadedBytes + report.downloadedBytes,
    });
    expect(harness.progress.at(-1)).toEqual({
      transferredBytes: report.uploadedBytes + report.downloadedBytes,
      totalBytes: report.uploadedBytes + report.downloadedBytes,
    });
  });

  it('runs calls on one engine one after another', async () => {
    const harness = createHarness();
    await harness.local.append(INDEX_LOG, logSegmentBytes(500));

    const [first, second] = await Promise.all([
      harness.engine.syncOnce(),
      harness.engine.syncOnce(),
    ]);

    expect(first.uploadedBytes).toBeGreaterThan(0);
    expect(second).toEqual(EMPTY_REPORT);
    expect(callsOf(harness, 'ensureNotebook')).toHaveLength(1);
  });

  it.each([0, -1, 1.5, Number.NaN])('rejects chunkBytes and concurrency of %s', (value) => {
    const local = new MemoryFileSystem();
    const remote = new MemoryRemoteStore();
    expect(() => new SyncEngine({ local, remote, chunkBytes: value })).toThrow(RangeError);
    expect(() => new SyncEngine({ local, remote, concurrency: value })).toThrow(RangeError);
  });
});

describe("SyncEngine — a writer's segments travel in the order they were written", () => {
  const OTHER_WRITER_LOG = fixtureSegmentPath('index', 1, 'log', OTHER_FIXTURE_REPLICA_ID);
  const OTHER_WRITER_LOG_2 = fixtureSegmentPath('index', 2, 'log', OTHER_FIXTURE_REPLICA_ID);
  const segmentPaths = [1, 2, 3, 4].map((number) => fixtureSegmentPath('index', number));
  const SEGMENT_BYTES = logSegmentBytes(120).length;

  async function fillWithTwoWriters(fileSystem: NotebookFileSystem): Promise<void> {
    // Written in an order that is neither the path order nor the order of the numbers.
    for (const number of [3, 1, 4, 2]) {
      await fileSystem.append(fixtureSegmentPath('index', number), logSegmentBytes(120, number));
    }
    await fileSystem.append(OTHER_WRITER_LOG_2, logSegmentBytes(120, 6));
    await fileSystem.append(OTHER_WRITER_LOG, logSegmentBytes(120, 5));
  }

  /** For each call on a segment: was every earlier segment of its writer already there in full? */
  function expectWriterOrder(calls: readonly RemoteCall[], sizes: Record<string, number>): void {
    const arrivedBytes = new Map<string, number>();
    for (const call of calls) {
      const path = call.path as string;
      const writerPaths = segmentPaths.includes(path)
        ? segmentPaths
        : [OTHER_WRITER_LOG, OTHER_WRITER_LOG_2];
      for (const earlierPath of writerPaths.slice(0, writerPaths.indexOf(path))) {
        expect(arrivedBytes.get(earlierPath), `${earlierPath} before ${path}`).toBe(
          sizes[earlierPath],
        );
      }
      arrivedBytes.set(path, (call.offset ?? 0) + (call.byteCount ?? 0));
    }
  }

  it('uploads one segment of a writer after the other, different writers side by side', async () => {
    const harness = createHarness({ chunkBytes: 50, concurrency: 4 });
    await fillWithTwoWriters(harness.local);

    await harness.engine.syncOnce();

    await expectSameFiles(harness);
    const appends = callsOf(harness, 'append');
    expectWriterOrder(appends, await filesOf(harness.local));
    // The two writers did not wait for each other.
    const firstOfOtherWriter = appends.findIndex((call) => call.path === OTHER_WRITER_LOG);
    const lastOfFirstWriter = appends.findLastIndex((call) => call.path === segmentPaths[3]);
    expect(firstOfOtherWriter).toBeLessThan(lastOfFirstWriter);
  });

  it('downloads one segment of a writer after the other', async () => {
    const harness = createHarness({ chunkBytes: 50, concurrency: 4 });
    await fillWithTwoWriters(harness.remoteFiles);

    await harness.engine.syncOnce();

    await expectSameFiles(harness);
    expectWriterOrder(callsOf(harness, 'read'), await filesOf(harness.remoteFiles));
  });

  it('never leaves a later segment on the remote without the whole of the earlier one', async () => {
    const harness = createHarness({
      chunkBytes: 50,
      decideFault: (call) =>
        call.method === 'append' && call.path === segmentPaths[1] && call.offset === 50
          ? { kind: 'cut-short', keepFraction: 0.5 }
          : null,
    });
    await fillWithTwoWriters(harness.local);

    await syncExpectingFailure(harness.engine);

    const remoteFiles = await filesOf(harness.remoteFiles);
    expect(remoteFiles[segmentPaths[0] as string]).toBe(SEGMENT_BYTES);
    expect(remoteFiles[segmentPaths[1] as string]).toBe(75);
    expect(remoteFiles[segmentPaths[2] as string]).toBeUndefined();
    expect(remoteFiles[segmentPaths[3] as string]).toBeUndefined();
  });

  it('never leaves a later segment locally without the whole of the earlier one', async () => {
    const harness = createHarness({
      chunkBytes: 50,
      decideFault: (call) =>
        call.method === 'read' && call.path === segmentPaths[1] && call.offset === 50
          ? { kind: 'drop-response' }
          : null,
    });
    await fillWithTwoWriters(harness.remoteFiles);

    await syncExpectingFailure(harness.engine);

    const localFiles = await filesOf(harness.local);
    expect(localFiles[segmentPaths[0] as string]).toBe(SEGMENT_BYTES);
    expect(localFiles[segmentPaths[1] as string]).toBe(50);
    expect(localFiles[segmentPaths[2] as string]).toBeUndefined();
    expect(localFiles[segmentPaths[3] as string]).toBeUndefined();
  });

  it('holds back the later segments of a writer whose segment the remote rejects', async () => {
    const memoryRemote = new MemoryRemoteStore();
    const local = new MemoryFileSystem();
    const remote = interceptCalls(memoryRemote, (methodName, parameters) => {
      if (methodName === 'append' && parameters[0] === segmentPaths[1]) {
        throw new RemoteRejectedError('too large');
      }
    });
    await fillWithTwoWriters(local);

    const report = await new SyncEngine({ local, remote }).syncOnce();

    expect(report.problems.map((problem) => problem.path)).toEqual([segmentPaths[1]]);
    expect(Object.keys(await filesOf(memoryRemote.fileSystem))).toEqual(
      [segmentPaths[0], OTHER_WRITER_LOG, OTHER_WRITER_LOG_2].sort(),
    );
  });

  it('sends a snapshot before the log segments its writer wrote after it', async () => {
    const harness = createHarness();
    const snapshot = fixtureSegmentPath('index', 2, 'snapshot');
    await harness.local.append(segmentPaths[2] as string, logSegmentBytes(40, 3));
    await harness.local.append(snapshot, snapshotSegmentBytes([segmentPaths[0] as string]));

    await harness.engine.syncOnce();

    expect(callsOf(harness, 'append').map((call) => call.path)).toEqual([
      snapshot,
      segmentPaths[2],
    ]);
  });
});

describe('SyncEngine — compare-and-append', () => {
  it('re-plans an upload from the size the remote reports', async () => {
    const bytes = logSegmentBytes(900);
    let harness: Harness | null = null;
    let hasInterfered = false;
    harness = createHarness({
      chunkBytes: 200,
      decideFault: (call) => {
        if (call.method === 'append' && !hasInterfered && harness !== null) {
          // Another device gets further with the same file just before this request lands.
          hasInterfered = true;
          void harness.remoteFiles.append(INDEX_LOG, bytes.slice(100, 450));
        }
        return null;
      },
    });
    await harness.local.append(INDEX_LOG, bytes);
    await harness.remoteFiles.append(INDEX_LOG, bytes.slice(0, 100));

    const report = await harness.engine.syncOnce();

    await expectSameFiles(harness);
    expect(report.problems).toEqual([]);
    expect(report.uploadedBytes).toBe(bytes.length - 450);
    expect(callsOf(harness, 'append').map((call) => call.offset)).toEqual([100, 450, 650, 850]);
  });

  it('turns an upload into a download when the remote turns out to be longer', async () => {
    const bytes = logSegmentBytes(900);
    let harness: Harness | null = null;
    let hasInterfered = false;
    harness = createHarness({
      decideFault: (call) => {
        if (call.method === 'append' && !hasInterfered && harness !== null) {
          hasInterfered = true;
          void harness.remoteFiles.append(INDEX_LOG, bytes.slice(100));
        }
        return null;
      },
    });
    await harness.local.append(INDEX_LOG, bytes.slice(0, 600));
    await harness.remoteFiles.append(INDEX_LOG, bytes.slice(0, 100));

    const report = await harness.engine.syncOnce();

    expect(await harness.local.read(INDEX_LOG)).toEqual(bytes);
    expect(report.uploadedBytes).toBe(0);
    expect(report.downloadedBytes).toBe(bytes.length - 600);
    expect(report.changedDirectories).toEqual(['index']);
  });

  it('re-plans a download from the size the local file really has', async () => {
    const bytes = logSegmentBytes(900);
    const harness = createHarness({ chunkBytes: 300 });
    let hasInterfered = false;
    const local = interceptCalls(harness.local, async (methodName) => {
      if (methodName === 'append' && !hasInterfered) {
        // Another tab downloads part of the same file first.
        hasInterfered = true;
        await harness.local.append(INDEX_LOG, bytes.slice(0, 500));
      }
    });
    const engine = new SyncEngine({ local, remote: harness.remote, chunkBytes: 300 });
    await harness.remoteFiles.append(INDEX_LOG, bytes);

    const report = await engine.syncOnce();

    expect(await harness.local.read(INDEX_LOG)).toEqual(bytes);
    expect(report.problems).toEqual([]);
    expect(report.downloadedBytes).toBe(bytes.length - 500);
    expect(callsOf(harness, 'read').map((call) => call.offset)).toEqual([0, 500, 800]);
  });

  it('never writes the same bytes twice when a request is duplicated', async () => {
    const harness = createHarness({
      chunkBytes: 128,
      decideFault: (call) => (call.method === 'append' ? { kind: 'duplicate' } : null),
    });
    await harness.local.append(INDEX_LOG, logSegmentBytes(700));

    await harness.engine.syncOnce();

    await expectSameFiles(harness);
  });

  it('gives up on a path that keeps moving, reports it, and removes nothing meanwhile', async () => {
    const bytes = logSegmentBytes(4000);
    let harness: Harness | null = null;
    let remoteSize = 10;
    harness = createHarness({
      decideFault: (call) => {
        if (call.method === 'append' && call.path === INDEX_LOG && harness !== null) {
          // A racing writer always gets one byte in first.
          void harness.remoteFiles.append(INDEX_LOG, bytes.slice(remoteSize, remoteSize + 1));
          remoteSize += 1;
        }
        return null;
      },
    });
    await harness.local.append(INDEX_LOG, bytes);
    await harness.remoteFiles.append(INDEX_LOG, bytes.slice(0, 10));
    await harness.local.append(OTHER_PAGE_LOG, logSegmentBytes(10));
    await harness.remoteFiles.append(OTHER_PAGE_LOG, logSegmentBytes(10));

    const report = await harness.engine.syncOnce({ deletedPageIds: [OTHER_PAGE_ID as PageId] });

    expect(report.problems).toEqual([
      { path: INDEX_LOG, reason: 'contended', message: expect.any(String) as string },
    ]);
    expect(callsOf(harness, 'append')).toHaveLength(3);
    expect(report.removedLocalPaths).toEqual([]);
    expect(report.removedRemotePaths).toEqual([]);
    expect(await harness.local.read(OTHER_PAGE_LOG)).not.toBeNull();
    expect((await harness.remoteFiles.read(INDEX_LOG))?.length).toBe(13);
  });

  it('copes with a local file that vanished or shrank after it was listed', async () => {
    const harness = createHarness();
    let hasInterfered = false;
    const local = interceptCalls(harness.local, async (methodName, parameters) => {
      if (methodName === 'read' && parameters[0] === INDEX_LOG && !hasInterfered) {
        hasInterfered = true;
        await harness.local.remove(INDEX_LOG);
      }
    });
    const engine = new SyncEngine({ local, remote: harness.remote });
    await harness.local.append(INDEX_LOG, logSegmentBytes(100));
    await harness.local.append(PAGE_LOG, logSegmentBytes(50, 1));

    const report = await engine.syncOnce();

    expect(report.problems).toEqual([]);
    expect(await filesOf(harness.remoteFiles)).toEqual({ [PAGE_LOG]: logSegmentBytes(50).length });
  });
});

describe('SyncEngine — supersession', () => {
  it('uploads the snapshot first and removes what it supersedes remotely only afterwards', async () => {
    const harness = createHarness({ chunkBytes: 32 });
    const snapshot = snapshotSegmentBytes([PAGE_LOG, PAGE_LOG_2], 100);
    await harness.local.append(PAGE_LOG, logSegmentBytes(300));
    await harness.local.append(PAGE_LOG_2, logSegmentBytes(200, 1));
    await harness.engine.syncOnce();
    await harness.local.append(PAGE_SNAPSHOT, snapshot);
    harness.remote.calls.length = 0;

    const report = await harness.engine.syncOnce();

    expect(report.uploadedBytes).toBe(snapshot.length);
    expect(report.removedLocalPaths).toEqual([PAGE_LOG, PAGE_LOG_2]);
    expect(report.removedRemotePaths).toEqual([PAGE_LOG, PAGE_LOG_2]);
    expect(report.changedDirectories).toEqual([FIXTURE_PAGE_DIRECTORY]);
    expect(await filesOf(harness.local)).toEqual({ [PAGE_SNAPSHOT]: snapshot.length });
    await expectSameFiles(harness);
    const calls = harness.remote.calls.map((call) => `${call.method} ${call.path ?? ''}`);
    const lastAppend = calls.lastIndexOf(`append ${PAGE_SNAPSHOT}`);
    expect(calls.indexOf(`remove ${PAGE_LOG}`)).toBeGreaterThan(lastAppend);
    expect(calls.indexOf(`remove ${PAGE_LOG_2}`)).toBeGreaterThan(lastAppend);
    expect(calls.filter((call) => call.startsWith('append'))).toHaveLength(
      Math.ceil(snapshot.length / 32),
    );
  });

  it('keeps the superseded files remotely while the snapshot is only partly there', async () => {
    const snapshot = snapshotSegmentBytes([PAGE_LOG], 400);
    let appendCount = 0;
    const harness = createHarness({
      chunkBytes: 100,
      decideFault: (call) => {
        if (call.method !== 'append' || call.path !== PAGE_SNAPSHOT) {
          return null;
        }
        appendCount += 1;
        return appendCount === 3 ? { kind: 'cut-short', keepFraction: 0.5 } : null;
      },
    });
    await harness.local.append(PAGE_LOG, logSegmentBytes(300));
    await harness.engine.syncOnce();
    await harness.local.append(PAGE_SNAPSHOT, snapshot);

    const failure = await syncExpectingFailure(harness.engine);

    expect(failure.cause).toBeInstanceOf(RemoteUnavailableError);
    expect(failure.report.removedRemotePaths).toEqual([]);
    expect(await filesOf(harness.remoteFiles)).toEqual({
      [PAGE_LOG]: logSegmentBytes(300).length,
      [PAGE_SNAPSHOT]: 250,
    });

    const report = await harness.engine.syncOnce();

    expect(report.uploadedBytes).toBe(snapshot.length - 250);
    expect(report.removedRemotePaths).toEqual([PAGE_LOG]);
    await expectSameFiles(harness);
    expect(await filesOf(harness.local)).toEqual({ [PAGE_SNAPSHOT]: snapshot.length });
  });

  it('downloads a snapshot without ever fetching what it supersedes', async () => {
    const harness = createHarness();
    const snapshot = snapshotSegmentBytes([PAGE_LOG, PAGE_LOG_2], 100);
    await harness.remoteFiles.append(PAGE_LOG, logSegmentBytes(5000));
    await harness.remoteFiles.append(PAGE_LOG_2, logSegmentBytes(4000, 1));
    await harness.remoteFiles.append(PAGE_SNAPSHOT, snapshot);

    const report = await harness.engine.syncOnce();

    expect(report.downloadedBytes).toBe(snapshot.length);
    expect(callsOf(harness, 'read').map((call) => call.path)).toEqual([PAGE_SNAPSHOT]);
    expect(report.removedRemotePaths).toEqual([PAGE_LOG, PAGE_LOG_2]);
    expect(await filesOf(harness.local)).toEqual({ [PAGE_SNAPSHOT]: snapshot.length });
    await expectSameFiles(harness);
  });

  it('does not resurrect a superseded segment that a stale replica still holds', async () => {
    const harness = createHarness();
    const snapshot = snapshotSegmentBytes([PAGE_LOG], 100);
    await harness.local.append(PAGE_LOG, logSegmentBytes(5000));
    await harness.remoteFiles.append(PAGE_SNAPSHOT, snapshot);

    const report = await harness.engine.syncOnce();

    expect(report.uploadedBytes).toBe(0);
    expect(callsOf(harness, 'append')).toEqual([]);
    expect(report.removedLocalPaths).toEqual([PAGE_LOG]);
    expect(await filesOf(harness.remoteFiles)).toEqual({ [PAGE_SNAPSHOT]: snapshot.length });
    await expectSameFiles(harness);
  });

  it('treats an incomplete snapshot as superseding nothing', async () => {
    const harness = createHarness();
    const snapshot = snapshotSegmentBytes([PAGE_LOG], 100);
    await harness.local.append(PAGE_LOG, logSegmentBytes(300));
    await harness.local.append(PAGE_SNAPSHOT, snapshot.slice(0, snapshot.length - 1));

    const report = await harness.engine.syncOnce();

    expect(report.removedLocalPaths).toEqual([]);
    expect(report.removedRemotePaths).toEqual([]);
    await expectSameFiles(harness);
    expect(Object.keys(await filesOf(harness.remoteFiles))).toEqual([PAGE_LOG, PAGE_SNAPSHOT]);
  });

  it('remembers what a snapshot supersedes without reading it again', async () => {
    const harness = createHarness();
    await harness.local.append(PAGE_SNAPSHOT, snapshotSegmentBytes([PAGE_LOG], 100));
    await harness.engine.syncOnce();
    // The stale file comes back on the remote, as a file-sync service might bring it back.
    await harness.remoteFiles.append(PAGE_LOG, logSegmentBytes(300));
    harness.remote.calls.length = 0;

    const report = await harness.engine.syncOnce();

    expect(report.removedRemotePaths).toEqual([PAGE_LOG]);
    expect(report.downloadedBytes).toBe(0);
    expect(callsOf(harness, 'read')).toEqual([]);
  });
});

describe('SyncEngine — tombstoned pages', () => {
  it('removes the page directory from both sides and transfers none of it', async () => {
    const harness = createHarness();
    await harness.local.append(PAGE_LOG, logSegmentBytes(300));
    await harness.local.append(`${FIXTURE_PAGE_DIRECTORY}/stray.bin`, fillerBytes(9));
    await harness.remoteFiles.append(PAGE_LOG_2, logSegmentBytes(200, 1));
    await harness.local.append(INDEX_LOG, logSegmentBytes(20));

    const report = await harness.engine.syncOnce({ deletedPageIds: [FIXTURE_PAGE_ID as PageId] });

    expect(report.uploadedBytes).toBe(logSegmentBytes(20).length);
    expect(report.downloadedBytes).toBe(0);
    expect(report.removedLocalPaths).toEqual([PAGE_LOG, `${FIXTURE_PAGE_DIRECTORY}/stray.bin`]);
    expect(report.removedRemotePaths).toEqual([PAGE_LOG_2]);
    expect(report.changedDirectories).toEqual([FIXTURE_PAGE_DIRECTORY]);
    expect(Object.keys(await filesOf(harness.local))).toEqual([INDEX_LOG]);
    await expectSameFiles(harness);
  });
});

describe('SyncEngine — assets and the manifest', () => {
  const createAsset = async (
    length: number,
  ): Promise<{ bytes: Uint8Array; path: string; temporaryPath: string }> => {
    const bytes = fillerBytes(length, 5);
    const path = assetPath(await hashAsset(bytes));
    return { bytes, path, temporaryPath: `${path}.download.tmp` };
  };

  it('downloads an asset in ranges, verifies it, and publishes it whole', async () => {
    const harness = createHarness({ chunkBytes: 1000 });
    const asset = await createAsset(2500);
    await harness.remoteFiles.writeAtomic(asset.path, asset.bytes);

    const report = await harness.engine.syncOnce();

    expect(await harness.local.read(asset.path)).toEqual(asset.bytes);
    expect(await harness.local.read(asset.temporaryPath)).toBeNull();
    expect(report.downloadedBytes).toBe(2500);
    expect(callsOf(harness, 'read').map((call) => [call.offset, call.byteCount])).toEqual([
      [0, 1000],
      [1000, 1000],
      [2000, 500],
    ]);
  });

  it('never exposes a partial asset, and resumes an interrupted download', async () => {
    const asset = await createAsset(2500);
    let readCount = 0;
    const harness = createHarness({
      chunkBytes: 1000,
      decideFault: (call) => {
        if (call.method !== 'read') {
          return null;
        }
        readCount += 1;
        return readCount === 3 ? { kind: 'drop-request' } : null;
      },
    });
    await harness.remoteFiles.writeAtomic(asset.path, asset.bytes);

    const failure = await syncExpectingFailure(harness.engine);

    expect(failure.report.downloadedBytes).toBe(2000);
    expect(failure.report.changedDirectories).toEqual([]);
    expect(await harness.local.read(asset.path)).toBeNull();
    expect(await harness.local.list('')).toEqual([]);
    harness.remote.calls.length = 0;

    const report = await harness.engine.syncOnce();

    expect(report.downloadedBytes).toBe(500);
    expect(callsOf(harness, 'read').map((call) => call.offset)).toEqual([2000]);
    expect(await harness.local.read(asset.path)).toEqual(asset.bytes);
    expect(await harness.local.read(asset.temporaryPath)).toBeNull();
  });

  it('refuses a remote asset that does not match its hash and leaves nothing behind', async () => {
    const harness = createHarness();
    const asset = await createAsset(500);
    const tampered = asset.bytes.slice();
    tampered[100] = (tampered[100] ?? 0) ^ 1;
    await harness.remoteFiles.writeAtomic(asset.path, tampered);
    await harness.remoteFiles.append(INDEX_LOG, logSegmentBytes(20));

    const report = await harness.engine.syncOnce();

    expect(report.problems).toEqual([
      { path: asset.path, reason: 'invalid-content', message: expect.any(String) as string },
    ]);
    expect(await harness.local.read(asset.path)).toBeNull();
    expect(await harness.local.read(asset.temporaryPath)).toBeNull();
    expect(Object.keys(await filesOf(harness.local))).toEqual([INDEX_LOG]);
  });

  it('does not upload a local asset that does not match its hash', async () => {
    const harness = createHarness();
    const asset = await createAsset(500);
    await harness.local.writeAtomic(asset.path, asset.bytes.slice(0, 499));

    const report = await harness.engine.syncOnce();

    expect(report.problems.map((problem) => problem.reason)).toEqual(['invalid-content']);
    expect(callsOf(harness, 'writeWhole')).toEqual([]);
    expect(await harness.remoteFiles.list('')).toEqual([]);
  });

  it('copies the manifest in either direction', async () => {
    const up = createHarness();
    await up.local.writeAtomic(MANIFEST_PATH, MANIFEST_BYTES);
    await up.engine.syncOnce();
    expect(await up.remoteFiles.read(MANIFEST_PATH)).toEqual(MANIFEST_BYTES);

    const down = createHarness();
    await down.remoteFiles.writeAtomic(MANIFEST_PATH, MANIFEST_BYTES);
    const report = await down.engine.syncOnce();
    expect(await down.local.read(MANIFEST_PATH)).toEqual(MANIFEST_BYTES);
    expect(report.changedDirectories).toEqual(['']);
  });

  it('copies a manifest of a newer format faithfully, but not something that is no manifest', async () => {
    const newer = new TextEncoder().encode(
      '{"format":"inkleaf-notebook","formatVersion":2,"notebookId":"nnnnnnnnnnnnnnnn"}',
    );
    const harness = createHarness();
    await harness.remoteFiles.writeAtomic(MANIFEST_PATH, newer);
    expect((await harness.engine.syncOnce()).problems).toEqual([]);
    expect(await harness.local.read(MANIFEST_PATH)).toEqual(newer);

    const broken = createHarness();
    await broken.remoteFiles.writeAtomic(MANIFEST_PATH, new TextEncoder().encode('<html>'));
    const report = await broken.engine.syncOnce();
    expect(report.problems.map((problem) => problem.reason)).toEqual(['invalid-content']);
    expect(await broken.local.read(MANIFEST_PATH)).toBeNull();
  });
});

describe('SyncEngine — failures', () => {
  it('stops on an unreachable remote and reports what had changed locally by then', async () => {
    const harness = createHarness({
      concurrency: 1,
      decideFault: (call) =>
        call.method === 'append' && call.path === PAGE_LOG ? { kind: 'drop-request' } : null,
    });
    await harness.remoteFiles.append(INDEX_LOG, logSegmentBytes(100));
    await harness.local.append(PAGE_LOG, logSegmentBytes(50, 1));

    const failure = await syncExpectingFailure(harness.engine);

    expect(failure.cause).toBeInstanceOf(RemoteUnavailableError);
    expect(failure.name).toBe('SyncFailedError');
    expect(failure.report).toEqual({
      ...EMPTY_REPORT,
      downloadedBytes: logSegmentBytes(100).length,
      changedDirectories: ['index'],
    });
  });

  it('stops when the remote refuses the token', async () => {
    const local = new MemoryFileSystem();
    const remote = interceptCalls(new MemoryRemoteStore(), (methodName) => {
      if (methodName === 'list') {
        throw new RemoteUnauthorizedError();
      }
    });
    const failure = await syncExpectingFailure(new SyncEngine({ local, remote }));
    expect(failure.cause).toBeInstanceOf(RemoteUnauthorizedError);
  });

  it('stops when local storage fails', async () => {
    const harness = createHarness();
    const local = interceptCalls(harness.local, (methodName) => {
      if (methodName === 'append') {
        throw new NotebookStorageError('quota-exceeded', 'full');
      }
    });
    await harness.remoteFiles.append(INDEX_LOG, logSegmentBytes(100));

    const failure = await syncExpectingFailure(new SyncEngine({ local, remote: harness.remote }));

    expect(failure.cause).toMatchObject({ name: 'NotebookStorageError', reason: 'quota-exceeded' });
  });

  it('carries on with other paths when the remote rejects one, and removes nothing', async () => {
    const memoryRemote = new MemoryRemoteStore();
    const local = new MemoryFileSystem();
    const refusedSegment = fixtureSegmentPath('index', 2);
    const remote = interceptCalls(memoryRemote, (methodName, parameters) => {
      if (methodName === 'append' && parameters[0] === refusedSegment) {
        throw new RemoteRejectedError('too large');
      }
    });
    await local.append(refusedSegment, logSegmentBytes(100));
    await local.append(INDEX_LOG, logSegmentBytes(50, 1));
    await local.append(OTHER_PAGE_LOG, logSegmentBytes(10));

    const report = await new SyncEngine({ local, remote }).syncOnce({
      deletedPageIds: [OTHER_PAGE_ID as PageId],
    });

    expect(report.problems).toEqual([
      { path: refusedSegment, reason: 'rejected', message: 'too large' },
    ]);
    expect(await memoryRemote.fileSystem.read(INDEX_LOG)).toEqual(logSegmentBytes(50, 1));
    expect(report.removedLocalPaths).toEqual([]);
  });

  it('creates the remote notebook again if it has disappeared', async () => {
    const local = new MemoryFileSystem();
    let remoteStore = new MemoryRemoteStore();
    const remote = {
      ensureNotebook: () => remoteStore.ensureNotebook(),
      list: () => remoteStore.list(),
      read: (...parameters: Parameters<MemoryRemoteStore['read']>) =>
        remoteStore.read(...parameters),
      append: (...parameters: Parameters<MemoryRemoteStore['append']>) =>
        remoteStore.append(...parameters),
      writeWhole: (...parameters: Parameters<MemoryRemoteStore['writeWhole']>) =>
        remoteStore.writeWhole(...parameters),
      remove: (path: string) => remoteStore.remove(path),
    };
    const engine = new SyncEngine({ local, remote });
    await local.append(INDEX_LOG, logSegmentBytes(100));
    await engine.syncOnce();
    remoteStore = new MemoryRemoteStore();

    const report = await engine.syncOnce();

    expect(report.uploadedBytes).toBe(logSegmentBytes(100).length);
    expect(await remoteStore.fileSystem.read(INDEX_LOG)).toEqual(logSegmentBytes(100));
  });
});

describe('SyncEngine — cancellation', () => {
  it('does nothing when the signal is already aborted', async () => {
    const harness = createHarness();
    await harness.local.append(INDEX_LOG, logSegmentBytes(100));

    const failure = await syncExpectingFailure(harness.engine, { signal: AbortSignal.abort() });

    expect(failure.cause).toMatchObject({ name: 'AbortError' });
    expect(harness.remote.calls).toEqual([]);
  });

  it('stops between two chunks, keeps what was sent, and resumes next time', async () => {
    const controller = new AbortController();
    let appendCount = 0;
    const harness = createHarness({
      chunkBytes: 100,
      decideFault: (call) => {
        if (call.method === 'append') {
          appendCount += 1;
          if (appendCount === 2) {
            controller.abort();
          }
        }
        return null;
      },
    });
    const bytes = logSegmentBytes(1000);
    await harness.local.append(INDEX_LOG, bytes);

    const failure = await syncExpectingFailure(harness.engine, { signal: controller.signal });

    expect(failure.cause).toMatchObject({ name: 'AbortError' });
    expect(failure.report.uploadedBytes).toBe(200);
    expect(await harness.remoteFiles.read(INDEX_LOG)).toEqual(bytes.slice(0, 200));

    const report = await harness.engine.syncOnce();
    expect(report.uploadedBytes).toBe(bytes.length - 200);
    await expectSameFiles(harness);
  });
});
