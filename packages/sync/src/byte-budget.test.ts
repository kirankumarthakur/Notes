import type { NotebookIndex, PageDocument, PageId, ReplicatedDocument } from '@inkleaf/core';
import { createNotebookIndex, createPageDocument, strokeSamplesFromPoints } from '@inkleaf/core';
import type { DocumentLogBinding, NotebookFileSystem } from '@inkleaf/storage';
import {
  bindDocumentToLog,
  createNotebookManifest,
  DocumentLog,
  INDEX_DIRECTORY,
  MemoryFileSystem,
  MemoryReplicaJournal,
  pageDirectory,
} from '@inkleaf/storage';
import { CountingFileSystem, interceptCalls } from '@inkleaf/storage/testing';
import { describe, expect, it } from 'vitest';
import { MemoryRemoteStore } from './memory-remote-store';
import { SyncEngine } from './sync-engine';
import type { RemoteCall } from './testing/faulty-remote-store';
import { FaultyRemoteStore } from './testing/faulty-remote-store';

/*
 * The byte budget of low-level design §8, measured on real documents persisted through real
 * document logs: what a sync moves is proportional to what changed, never to the notebook.
 */

const KIBIBYTE = 1024;
const PAGE_COUNT = 12;
const STROKES_PER_PAGE = 150;
const NOW_MS = Date.UTC(2026, 11, 13);

interface OpenDocument<Document extends ReplicatedDocument> {
  readonly document: Document;
  readonly log: DocumentLog;
  readonly binding: DocumentLogBinding;
}

/** One installation: its files, its journal, and the documents its current session has open. */
class Device {
  readonly files = new MemoryFileSystem();
  readonly countedFiles = new CountingFileSystem(this.files);
  private readonly journal = new MemoryReplicaJournal();
  private readonly openDocuments = new Map<string, OpenDocument<ReplicatedDocument>>();

  async openIndex(): Promise<OpenDocument<NotebookIndex>> {
    return this.open(INDEX_DIRECTORY, createNotebookIndex);
  }

  async openPage(pageId: PageId): Promise<OpenDocument<PageDocument>> {
    return this.open(pageDirectory(pageId), () => createPageDocument(pageId));
  }

  /** Ends the session cleanly: everything is flushed and every open segment sealed. */
  async closeSession(): Promise<void> {
    for (const open of this.openDocuments.values()) {
      await open.binding.close();
      open.document.destroy();
    }
    this.openDocuments.clear();
  }

  private async open<Document extends ReplicatedDocument>(
    directory: string,
    createDocument: () => Document,
  ): Promise<OpenDocument<Document>> {
    const existing = this.openDocuments.get(directory);
    if (existing !== undefined) {
      return existing as OpenDocument<Document>;
    }
    const document = createDocument();
    // Flushes are asked for explicitly, so no timer outlives a test.
    const log = new DocumentLog(this.files, this.journal, directory, {
      now: () => NOW_MS,
      scheduleTimeout: () => () => undefined,
    });
    const open = { document, log, binding: await bindDocumentToLog(document, log) };
    this.openDocuments.set(directory, open);
    return open;
  }
}

/** A pen stroke of about a second: `pointCount` samples along a wavy line. */
function addStroke(document: PageDocument, seed: number, pointCount = 120): void {
  const points = Array.from({ length: pointCount }, (_, index) => ({
    x: 60 + ((seed * 37) % 400) + index * 2.5,
    y: 80 + ((seed * 91) % 900) + Math.sin((index + seed) / 6) * 14,
    pressure: 0.35 + 0.4 * Math.abs(Math.sin((index + seed) / 17)),
    timeMs: index * 8,
  }));
  document.addStroke({
    style: { layer: 'over-text', brush: 'pen/1', color: '#1a1a1aff', width: 2 },
    samples: strokeSamplesFromPoints(points),
    input: 'pen',
    startedAt: NOW_MS + seed,
  });
}

interface Harness {
  readonly device: Device;
  readonly remoteFiles: MemoryFileSystem;
  readonly remote: FaultyRemoteStore;
  readonly engine: SyncEngine;
  readonly pageIds: PageId[];
}

/** A device holding a notebook of several megabytes of ink, in sync with a remote. */
async function createLargeSyncedNotebook(chunkBytes?: number): Promise<Harness> {
  const device = new Device();
  await createNotebookManifest(device.files, { now: () => NOW_MS });
  const index = await device.openIndex();
  const pageIds: PageId[] = [];
  for (let pageNumber = 0; pageNumber < PAGE_COUNT; pageNumber += 1) {
    const pageId = index.document.createPage(`Lecture ${pageNumber + 1}`);
    pageIds.push(pageId);
    const page = await device.openPage(pageId);
    for (let stroke = 0; stroke < STROKES_PER_PAGE; stroke += 1) {
      addStroke(page.document, pageNumber * STROKES_PER_PAGE + stroke);
    }
    await page.log.flush();
  }
  await index.log.flush();

  const memoryRemote = new MemoryRemoteStore();
  const remote = new FaultyRemoteStore(memoryRemote);
  const engine = new SyncEngine({
    local: device.countedFiles,
    remote,
    ...(chunkBytes === undefined ? {} : { chunkBytes }),
  });
  await engine.syncOnce();
  remote.calls.length = 0;
  device.countedFiles.resetCounts();
  return { device, remoteFiles: memoryRemote.fileSystem, remote, engine, pageIds };
}

async function totalBytes(fileSystem: NotebookFileSystem): Promise<number> {
  return (await fileSystem.list('')).reduce((total, entry) => total + entry.size, 0);
}

async function sizesOf(fileSystem: NotebookFileSystem): Promise<Map<string, number>> {
  return new Map((await fileSystem.list('')).map((entry) => [entry.path, entry.size]));
}

const sentBytes = (calls: readonly RemoteCall[]): number =>
  calls
    .filter((call) => call.method === 'append' || call.method === 'writeWhole')
    .reduce((total, call) => total + (call.byteCount ?? 0), 0);

const contentCalls = (calls: readonly RemoteCall[]): RemoteCall[] =>
  calls.filter((call) => call.method !== 'list' && call.method !== 'ensureNotebook');

describe('sync byte budget', () => {
  it('uploads less than 2 KiB for one more stroke on a large notebook', async () => {
    const harness = await createLargeSyncedNotebook();
    const notebookBytes = await totalBytes(harness.device.files);
    expect(notebookBytes).toBeGreaterThan(1024 * KIBIBYTE);
    const page = await harness.device.openPage(harness.pageIds[7] as PageId);

    addStroke(page.document, 99_991);
    await page.log.flush();
    const report = await harness.engine.syncOnce();

    console.log('ONE STROKE', report.uploadedBytes, 'NOTEBOOK', notebookBytes);
    expect(report.uploadedBytes).toBeGreaterThan(0);
    expect(report.uploadedBytes).toBeLessThan(2 * KIBIBYTE);
    expect(report.downloadedBytes).toBe(0);
    // What went over the wire is that stroke and nothing else: one append, no reads.
    expect(contentCalls(harness.remote.calls)).toEqual([
      expect.objectContaining({ method: 'append', byteCount: report.uploadedBytes }),
    ]);
    expect(harness.device.countedFiles.bytesRead).toBe(report.uploadedBytes);
    expect(await sizesOf(harness.remoteFiles)).toEqual(await sizesOf(harness.device.files));
  });

  it('uploads less than 2 KiB for one more stroke made in a new session', async () => {
    const harness = await createLargeSyncedNotebook();
    await harness.device.closeSession();
    await harness.engine.syncOnce();
    harness.remote.calls.length = 0;
    const page = await harness.device.openPage(harness.pageIds[3] as PageId);

    addStroke(page.document, 99_992);
    await page.log.flush();
    // A new session starts a new segment file: its header is part of the budget.
    const report = await harness.engine.syncOnce();

    expect(report.uploadedBytes).toBeGreaterThan(0);
    expect(report.uploadedBytes).toBeLessThan(2 * KIBIBYTE);
    expect(sentBytes(harness.remote.calls)).toBe(report.uploadedBytes);
    expect(harness.remote.calls.filter((call) => call.method === 'read')).toEqual([]);
  });

  it('transfers no file content when nothing changed', async () => {
    const harness = await createLargeSyncedNotebook();

    const report = await harness.engine.syncOnce();

    expect(report).toEqual({
      uploadedBytes: 0,
      downloadedBytes: 0,
      changedDirectories: [],
      removedLocalPaths: [],
      removedRemotePaths: [],
      problems: [],
    });
    // One listing of each side, and not a byte of any file.
    expect(harness.remote.calls).toEqual([{ method: 'list', path: null }]);
    expect(harness.device.countedFiles.listCount).toBe(1);
    expect(harness.device.countedFiles.readCount).toBe(0);
  });

  it('transfers no file content when a restarted app syncs an unchanged notebook', async () => {
    const harness = await createLargeSyncedNotebook();
    const restartedEngine = new SyncEngine({
      local: harness.device.countedFiles,
      remote: harness.remote,
    });

    const report = await restartedEngine.syncOnce();

    expect(report.uploadedBytes + report.downloadedBytes).toBe(0);
    expect(contentCalls(harness.remote.calls)).toEqual([]);
    expect(harness.device.countedFiles.bytesRead).toBe(0);
  });

  it('uploads a snapshot once and removes what it supersedes only once it is complete remotely', async () => {
    const harness = await createLargeSyncedNotebook(4 * KIBIBYTE);
    const pageId = harness.pageIds[5] as PageId;
    const directory = pageDirectory(pageId);
    // The session that wrote the page, and two more: three sealed segments on both sides.
    for (let session = 0; session < 3; session += 1) {
      const page = await harness.device.openPage(pageId);
      addStroke(page.document, 77_000 + session);
      await harness.device.closeSession();
      await harness.engine.syncOnce();
    }
    const segmentsBefore = [...(await sizesOf(harness.remoteFiles)).keys()].filter((path) =>
      path.startsWith(`${directory}/`),
    );
    expect(segmentsBefore).toHaveLength(3);

    const page = await harness.device.openPage(pageId);
    const compaction = await page.log.compact(page.document);
    if (compaction.status !== 'compacted') {
      throw new Error(`Expected a compaction, got ${JSON.stringify(compaction)}`);
    }
    const { snapshotPath, supersededPaths } = compaction;
    expect([...supersededPaths].sort()).toEqual(segmentsBefore.sort());
    const snapshotBytes = (await sizesOf(harness.device.files)).get(snapshotPath) as number;
    expect(snapshotBytes).toBeGreaterThan(8 * KIBIBYTE);

    // Watch the remote from the inside: how much of the snapshot it holds at each removal.
    const snapshotSizeAtRemoval: number[] = [];
    const watchingRemote = interceptCalls(harness.remote, async (methodName) => {
      if (methodName === 'remove') {
        const [snapshotEntry] = await harness.remoteFiles.list(snapshotPath);
        snapshotSizeAtRemoval.push(snapshotEntry?.size ?? 0);
      }
    });
    const engine = new SyncEngine({
      local: harness.device.countedFiles,
      remote: watchingRemote,
      chunkBytes: 4 * KIBIBYTE,
    });
    harness.remote.calls.length = 0;

    const report = await engine.syncOnce();

    // The snapshot went up exactly once, each byte at its own offset, and nothing else did.
    const appends = harness.remote.calls.filter((call) => call.method === 'append');
    expect(appends.every((call) => call.path === snapshotPath)).toBe(true);
    expect(appends.length).toBeGreaterThan(2);
    let expectedOffset = 0;
    for (const call of appends) {
      expect(call.offset).toBe(expectedOffset);
      expectedOffset += call.byteCount ?? 0;
    }
    expect(expectedOffset).toBe(snapshotBytes);
    expect(report.uploadedBytes).toBe(snapshotBytes);
    expect(report.downloadedBytes).toBe(0);

    // Every superseded file was removed remotely, and only after the last byte of the snapshot.
    expect([...report.removedRemotePaths].sort()).toEqual([...supersededPaths].sort());
    const lastAppendIndex = harness.remote.calls.findLastIndex((call) => call.method === 'append');
    const firstRemoveIndex = harness.remote.calls.findIndex((call) => call.method === 'remove');
    expect(firstRemoveIndex).toBeGreaterThan(lastAppendIndex);
    expect(snapshotSizeAtRemoval).toHaveLength(supersededPaths.length);
    expect(snapshotSizeAtRemoval.every((size) => size === snapshotBytes)).toBe(true);
    const remoteSegments = [...(await sizesOf(harness.remoteFiles)).keys()].filter((path) =>
      path.startsWith(`${directory}/`),
    );
    expect(remoteSegments).toEqual([snapshotPath]);

    // The next sync has nothing left to do: the snapshot is not sent a second time.
    harness.remote.calls.length = 0;
    const idleReport = await engine.syncOnce();
    expect(idleReport.uploadedBytes + idleReport.downloadedBytes).toBe(0);
    expect(contentCalls(harness.remote.calls)).toEqual([]);
  });

  it('keeps every superseded file remotely while the snapshot upload is interrupted', async () => {
    const harness = await createLargeSyncedNotebook(4 * KIBIBYTE);
    const pageId = harness.pageIds[2] as PageId;
    const directory = pageDirectory(pageId);
    const page = await harness.device.openPage(pageId);
    addStroke(page.document, 88_000);
    await harness.device.closeSession();
    await harness.engine.syncOnce();
    const reopened = await harness.device.openPage(pageId);
    const compaction = await reopened.log.compact(reopened.document);
    if (compaction.status !== 'compacted') {
      throw new Error(`Expected a compaction, got ${JSON.stringify(compaction)}`);
    }
    let appendCount = 0;
    const unreliableRemote = new FaultyRemoteStore(harness.remote, (call) => {
      appendCount += call.method === 'append' ? 1 : 0;
      return call.method === 'append' && appendCount === 3 ? { kind: 'drop-request' } : null;
    });
    const engine = new SyncEngine({
      local: harness.device.files,
      remote: unreliableRemote,
      chunkBytes: 4 * KIBIBYTE,
    });

    await expect(engine.syncOnce()).rejects.toThrow(/request was lost/);

    const remoteSizes = await sizesOf(harness.remoteFiles);
    expect(remoteSizes.get(compaction.snapshotPath)).toBe(8 * KIBIBYTE);
    for (const supersededPath of compaction.supersededPaths) {
      expect(remoteSizes.has(supersededPath), supersededPath).toBe(true);
    }

    // The retry sends the rest of the snapshot, not the snapshot, and then cleans up.
    harness.remote.calls.length = 0;
    const report = await engine.syncOnce();
    const snapshotBytes = (await sizesOf(harness.device.files)).get(
      compaction.snapshotPath,
    ) as number;
    expect(report.uploadedBytes).toBe(snapshotBytes - 8 * KIBIBYTE);
    expect([...report.removedRemotePaths].sort()).toEqual([...compaction.supersededPaths].sort());
    expect(
      [...(await sizesOf(harness.remoteFiles)).keys()].filter((path) =>
        path.startsWith(`${directory}/`),
      ),
    ).toEqual([compaction.snapshotPath]);
  });

  it('brings a new device up to date with the snapshot, never with what it replaced', async () => {
    const harness = await createLargeSyncedNotebook();
    const pageId = harness.pageIds[0] as PageId;
    const page = await harness.device.openPage(pageId);
    const compaction = await page.log.compact(page.document);
    if (compaction.status !== 'compacted') {
      throw new Error(`Expected a compaction, got ${JSON.stringify(compaction)}`);
    }
    // The new device arrives while the remote still holds both the snapshot and the old files.
    await harness.remoteFiles.append(
      compaction.snapshotPath,
      (await harness.device.files.read(compaction.snapshotPath)) as Uint8Array,
    );
    const remoteSizes = await sizesOf(harness.remoteFiles);
    const supersededBytes = compaction.supersededPaths.reduce(
      (total, path) => total + (remoteSizes.get(path) ?? 0),
      0,
    );
    expect(supersededBytes).toBeGreaterThan(64 * KIBIBYTE);
    const newDevice = new Device();
    const remote = new FaultyRemoteStore(new MemoryRemoteStore(harness.remoteFiles));

    const report = await new SyncEngine({ local: newDevice.files, remote }).syncOnce();

    const fetchedPaths = new Set(
      remote.calls.filter((call) => call.method === 'read').map((call) => call.path),
    );
    expect(fetchedPaths.has(compaction.snapshotPath)).toBe(true);
    for (const supersededPath of compaction.supersededPaths) {
      expect(fetchedPaths.has(supersededPath), supersededPath).toBe(false);
    }
    const remoteBytes = [...remoteSizes.values()].reduce((total, size) => total + size, 0);
    expect(report.downloadedBytes).toBe(remoteBytes - supersededBytes);
    const received = await newDevice.openPage(pageId);
    expect(received.document.listElements()).toHaveLength(STROKES_PER_PAGE);
    expect(received.document.isEquivalentTo([page.document.encodeState()])).toBe(true);
  });
});
