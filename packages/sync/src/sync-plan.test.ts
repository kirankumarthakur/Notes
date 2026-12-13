import type { FileEntry } from '@inkleaf/storage';
import { describe, expect, it } from 'vitest';
import type { CompleteSnapshot, SyncStep } from './sync-plan';
import { planSync, syncStepBytes, syncStepStage } from './sync-plan';

const REPLICA = '0123456789abcdef';
const PAGE = 'pppppppppppppppp';
const OTHER_PAGE = 'qqqqqqqqqqqqqqqq';
const LOG = `pages/${PAGE}/${REPLICA}-000001-aaaaaaaa.ilog`;
const LOG_2 = `pages/${PAGE}/${REPLICA}-000002-bbbbbbbb.ilog`;
const SNAPSHOT = `pages/${PAGE}/${REPLICA}-000003-cccccccc.isnap`;
const SNAPSHOT_2 = `pages/${PAGE}/${REPLICA}-000004-dddddddd.isnap`;
const INDEX_LOG = `index/${REPLICA}-000001-eeeeeeee.ilog`;
const OTHER_LOG = `pages/${OTHER_PAGE}/${REPLICA}-000001-ffffffff.ilog`;
const ASSET = `assets/ab/${'ab'.repeat(32)}`;
const MANIFEST = 'inkleaf.json';

type Files = Readonly<Record<string, number>>;

const entries = (files: Files): FileEntry[] =>
  Object.entries(files).map(([path, size]) => ({ path, size }));

const plan = (
  local: Files,
  remote: Files,
  options: { snapshots?: CompleteSnapshot[]; deletedPageIds?: string[] } = {},
): SyncStep[] =>
  planSync({
    localEntries: entries(local),
    remoteEntries: entries(remote),
    completeSnapshots: options.snapshots ?? [],
    deletedPageIds: options.deletedPageIds ?? [],
  });

const snapshot = (
  path: string,
  sizeBytes: number,
  ...supersededPaths: string[]
): CompleteSnapshot => ({ path, sizeBytes, supersededPaths });

const upload = (path: string, fromOffset: number, toOffset: number): SyncStep => ({
  kind: 'upload',
  path,
  fromOffset,
  toOffset,
  isSnapshot: path.endsWith('.isnap'),
});

const download = (path: string, fromOffset: number, toOffset: number): SyncStep => ({
  kind: 'download',
  path,
  fromOffset,
  toOffset,
  isSnapshot: path.endsWith('.isnap'),
});

describe('planSync — one row of the table at a time', () => {
  interface Row {
    readonly name: string;
    readonly local: Files;
    readonly remote: Files;
    readonly snapshots?: CompleteSnapshot[];
    readonly deletedPageIds?: string[];
    readonly steps: SyncStep[];
  }

  const rows: Row[] = [
    { name: 'nothing anywhere', local: {}, remote: {}, steps: [] },
    {
      name: 'segment only local → upload from 0',
      local: { [LOG]: 40 },
      remote: {},
      steps: [upload(LOG, 0, 40)],
    },
    {
      name: 'segment longer locally → upload the tail',
      local: { [LOG]: 40 },
      remote: { [LOG]: 25 },
      steps: [upload(LOG, 25, 40)],
    },
    {
      name: 'segment only remote → download from 0',
      local: {},
      remote: { [INDEX_LOG]: 12 },
      steps: [download(INDEX_LOG, 0, 12)],
    },
    {
      name: 'segment longer remotely → download the tail',
      local: { [LOG]: 8 },
      remote: { [LOG]: 30 },
      steps: [download(LOG, 8, 30)],
    },
    {
      name: 'segment of equal size → nothing',
      local: { [LOG]: 30, [INDEX_LOG]: 0 },
      remote: { [LOG]: 30, [INDEX_LOG]: 0 },
      steps: [],
    },
    {
      name: 'empty segment on one side only → nothing to send',
      local: { [LOG]: 0 },
      remote: {},
      steps: [],
    },
    {
      name: 'snapshot segments travel like any segment',
      local: { [SNAPSHOT]: 100 },
      remote: { [SNAPSHOT]: 60 },
      steps: [upload(SNAPSHOT, 60, 100)],
    },
    {
      name: 'asset only local → copy whole to remote',
      local: { [ASSET]: 500 },
      remote: {},
      steps: [{ kind: 'copy-whole', path: ASSET, direction: 'to-remote', sizeBytes: 500 }],
    },
    {
      name: 'asset only remote → copy whole to local',
      local: {},
      remote: { [ASSET]: 500 },
      steps: [{ kind: 'copy-whole', path: ASSET, direction: 'to-local', sizeBytes: 500 }],
    },
    {
      name: 'manifest only local → copy whole to remote',
      local: { [MANIFEST]: 140 },
      remote: {},
      steps: [{ kind: 'copy-whole', path: MANIFEST, direction: 'to-remote', sizeBytes: 140 }],
    },
    {
      name: 'manifest only remote → copy whole to local',
      local: {},
      remote: { [MANIFEST]: 140 },
      steps: [{ kind: 'copy-whole', path: MANIFEST, direction: 'to-local', sizeBytes: 140 }],
    },
    {
      name: 'asset and manifest on both sides → nothing, whatever the sizes',
      local: { [ASSET]: 500, [MANIFEST]: 140 },
      remote: { [ASSET]: 499, [MANIFEST]: 141 },
      steps: [],
    },
    {
      name: 'superseded on both sides, both hold the snapshot → removed from both',
      local: { [LOG]: 40, [SNAPSHOT]: 90 },
      remote: { [LOG]: 40, [SNAPSHOT]: 90 },
      snapshots: [snapshot(SNAPSHOT, 90, LOG)],
      steps: [
        { kind: 'remove-local', path: LOG },
        { kind: 'remove-remote', path: LOG },
      ],
    },
    {
      name: 'local holds the snapshot, remote does not → local copy removed, remote copy kept, nothing transferred',
      local: { [LOG]: 40, [SNAPSHOT]: 90 },
      remote: { [LOG]: 25 },
      snapshots: [snapshot(SNAPSHOT, 90, LOG)],
      steps: [upload(SNAPSHOT, 0, 90), { kind: 'remove-local', path: LOG }],
    },
    {
      name: 'remote holds only part of the snapshot → it is not superseded there',
      local: { [SNAPSHOT]: 90 },
      remote: { [LOG]: 40, [SNAPSHOT]: 89 },
      snapshots: [snapshot(SNAPSHOT, 90, LOG)],
      steps: [upload(SNAPSHOT, 89, 90)],
    },
    {
      name: 'remote holds the snapshot, local only part → remote copy removed, local kept, not uploaded',
      local: { [LOG]: 40, [SNAPSHOT]: 10 },
      remote: { [LOG]: 25, [SNAPSHOT]: 90 },
      snapshots: [snapshot(SNAPSHOT, 90, LOG)],
      steps: [download(SNAPSHOT, 10, 90), { kind: 'remove-remote', path: LOG }],
    },
    {
      name: 'superseded segment present only where the snapshot is not → neither sent nor removed',
      local: { [SNAPSHOT]: 90 },
      remote: { [LOG]: 40 },
      snapshots: [snapshot(SNAPSHOT, 90, LOG)],
      steps: [upload(SNAPSHOT, 0, 90)],
    },
    {
      name: 'a snapshot nobody holds whole supersedes nothing',
      local: { [LOG]: 40, [SNAPSHOT]: 50 },
      remote: { [LOG]: 10, [SNAPSHOT]: 20 },
      snapshots: [snapshot(SNAPSHOT, 90, LOG)],
      steps: [upload(SNAPSHOT, 20, 50), upload(LOG, 10, 40)],
    },
    {
      name: 'a copy longer than the complete snapshot is not the complete snapshot',
      local: { [LOG]: 40, [SNAPSHOT]: 91 },
      remote: { [LOG]: 10 },
      snapshots: [snapshot(SNAPSHOT, 90, LOG)],
      steps: [upload(SNAPSHOT, 0, 91), upload(LOG, 10, 40)],
    },
    {
      name: 'a superseded snapshot is removed like any superseded segment',
      local: { [SNAPSHOT]: 90, [SNAPSHOT_2]: 120 },
      remote: { [SNAPSHOT]: 90, [SNAPSHOT_2]: 120, [LOG]: 3 },
      snapshots: [snapshot(SNAPSHOT, 90, LOG), snapshot(SNAPSHOT_2, 120, SNAPSHOT, LOG)],
      steps: [
        { kind: 'remove-remote', path: LOG },
        { kind: 'remove-local', path: SNAPSHOT },
        { kind: 'remove-remote', path: SNAPSHOT },
      ],
    },
    {
      name: 'a snapshot cannot supersede itself or a file in another directory',
      local: { [SNAPSHOT]: 90, [INDEX_LOG]: 5, [OTHER_LOG]: 7 },
      remote: { [SNAPSHOT]: 90, [INDEX_LOG]: 5, [OTHER_LOG]: 7 },
      snapshots: [snapshot(SNAPSHOT, 90, SNAPSHOT, INDEX_LOG, OTHER_LOG)],
      steps: [],
    },
    {
      name: 'tombstoned page: everything under it removed from both sides, nothing transferred',
      local: { [LOG]: 40, [SNAPSHOT]: 5, [`pages/${PAGE}/stray.txt`]: 3 },
      remote: { [LOG]: 10, [LOG_2]: 99 },
      deletedPageIds: [PAGE],
      steps: [
        { kind: 'remove-local', path: LOG },
        { kind: 'remove-remote', path: LOG },
        { kind: 'remove-remote', path: LOG_2 },
        { kind: 'remove-local', path: SNAPSHOT },
        { kind: 'remove-local', path: `pages/${PAGE}/stray.txt` },
      ],
    },
    {
      name: 'tombstoned and superseded at once → one removal per side',
      local: { [LOG]: 40, [SNAPSHOT]: 90 },
      remote: { [LOG]: 40 },
      snapshots: [snapshot(SNAPSHOT, 90, LOG)],
      deletedPageIds: [PAGE],
      steps: [
        { kind: 'remove-local', path: LOG },
        { kind: 'remove-remote', path: LOG },
        { kind: 'remove-local', path: SNAPSHOT },
      ],
    },
    {
      name: 'a tombstone for another page changes nothing here',
      local: { [LOG]: 40 },
      remote: {},
      deletedPageIds: [OTHER_PAGE],
      steps: [upload(LOG, 0, 40)],
    },
    {
      name: 'files the format does not define are left alone',
      local: {
        'notes.txt': 10,
        [`pages/${PAGE}/readme.md`]: 4,
        'index/not-a-segment.ilog': 9,
        [`pages/${PAGE}/nested/${REPLICA}-000001-aaaaaaaa.ilog`]: 9,
        'assets/ab/not-a-hash': 2,
        [`assets/cd/${'ab'.repeat(32)}`]: 2,
      },
      remote: { 'other.bin': 1, 'pages/not-a-page-id/x.ilog': 5 },
      steps: [],
    },
  ];

  it.each(rows)('$name', (row) => {
    expect(
      plan(row.local, row.remote, {
        ...(row.snapshots === undefined ? {} : { snapshots: row.snapshots }),
        ...(row.deletedPageIds === undefined ? {} : { deletedPageIds: row.deletedPageIds }),
      }),
    ).toEqual(row.steps);
  });
});

describe('planSync — mixed cases', () => {
  it('orders snapshot downloads, downloads, snapshot uploads, uploads, copies, removals', () => {
    const remoteSnapshot = `index/${REPLICA}-000009-gggggggg.isnap`;
    const steps = plan(
      {
        [LOG]: 40,
        [LOG_2]: 10,
        [SNAPSHOT]: 90,
        [ASSET]: 500,
        [OTHER_LOG]: 4,
      },
      {
        [LOG]: 40,
        [LOG_2]: 5,
        [INDEX_LOG]: 77,
        [remoteSnapshot]: 33,
        [MANIFEST]: 140,
        [OTHER_LOG]: 9,
      },
      { snapshots: [snapshot(SNAPSHOT, 90, LOG)], deletedPageIds: [OTHER_PAGE] },
    );
    expect(steps).toEqual([
      download(remoteSnapshot, 0, 33),
      download(INDEX_LOG, 0, 77),
      upload(SNAPSHOT, 0, 90),
      upload(LOG_2, 5, 10),
      { kind: 'copy-whole', path: ASSET, direction: 'to-remote', sizeBytes: 500 },
      { kind: 'copy-whole', path: MANIFEST, direction: 'to-local', sizeBytes: 140 },
      { kind: 'remove-local', path: LOG },
      { kind: 'remove-local', path: OTHER_LOG },
      { kind: 'remove-remote', path: OTHER_LOG },
    ]);
    expect(steps.map(syncStepStage)).toEqual([0, 1, 2, 3, 4, 4, 5, 5, 5]);
  });

  it('removes the superseded copy remotely only in a plan made after the snapshot is there', () => {
    const snapshots = [snapshot(SNAPSHOT, 90, LOG, LOG_2)];
    const before = plan(
      { [LOG]: 40, [LOG_2]: 10, [SNAPSHOT]: 90 },
      { [LOG]: 40, [LOG_2]: 10 },
      { snapshots },
    );
    expect(before.filter((step) => step.kind === 'remove-remote')).toEqual([]);
    expect(before).toContainEqual(upload(SNAPSHOT, 0, 90));

    const after = plan(
      { [SNAPSHOT]: 90 },
      { [LOG]: 40, [LOG_2]: 10, [SNAPSHOT]: 90 },
      { snapshots },
    );
    expect(after).toEqual([
      { kind: 'remove-remote', path: LOG },
      { kind: 'remove-remote', path: LOG_2 },
    ]);
  });

  it('never plans a transfer for a path it also removes', () => {
    const steps = plan(
      { [LOG]: 40, [SNAPSHOT]: 90, [OTHER_LOG]: 8 },
      { [LOG]: 60, [OTHER_LOG]: 2 },
      { snapshots: [snapshot(SNAPSHOT, 90, LOG)], deletedPageIds: [OTHER_PAGE] },
    );
    const removedPaths = new Set(
      steps
        .filter((step) => step.kind === 'remove-local' || step.kind === 'remove-remote')
        .map((step) => step.path),
    );
    const transferredPaths = steps
      .filter((step) => step.kind === 'upload' || step.kind === 'download')
      .map((step) => step.path);
    expect(transferredPaths).toEqual([SNAPSHOT]);
    expect(transferredPaths.some((path) => removedPaths.has(path))).toBe(false);
  });

  it('is symmetric: swapping the sides swaps the directions', () => {
    const one = { [LOG]: 40, [SNAPSHOT]: 90, [ASSET]: 5, [INDEX_LOG]: 3 };
    const other = { [LOG]: 12, [LOG_2]: 6, [MANIFEST]: 140, [INDEX_LOG]: 9 };
    const options = { snapshots: [snapshot(SNAPSHOT, 90, LOG)] };
    const mirror = (step: SyncStep): SyncStep => {
      switch (step.kind) {
        case 'upload':
          return { ...step, kind: 'download' };
        case 'download':
          return { ...step, kind: 'upload' };
        case 'copy-whole':
          return { ...step, direction: step.direction === 'to-local' ? 'to-remote' : 'to-local' };
        case 'remove-local':
          return { kind: 'remove-remote', path: step.path };
        case 'remove-remote':
          return { kind: 'remove-local', path: step.path };
      }
    };
    const byPath = (steps: SyncStep[]): SyncStep[] =>
      [...steps].sort((left, right) =>
        `${left.path} ${left.kind}` < `${right.path} ${right.kind}` ? -1 : 1,
      );
    expect(byPath(plan(other, one, options))).toEqual(
      byPath(plan(one, other, options).map(mirror)),
    );
  });

  it('plans nothing once both sides are level', () => {
    const files = { [LOG_2]: 10, [SNAPSHOT]: 90, [ASSET]: 5, [MANIFEST]: 140, [INDEX_LOG]: 3 };
    expect(plan(files, files, { snapshots: [snapshot(SNAPSHOT, 90, LOG)] })).toEqual([]);
  });

  it('uses the last entry when a listing names a path twice', () => {
    expect(
      planSync({
        localEntries: [
          { path: LOG, size: 1 },
          { path: LOG, size: 7 },
        ],
        remoteEntries: [],
        completeSnapshots: [],
        deletedPageIds: [],
      }),
    ).toEqual([upload(LOG, 0, 7)]);
  });

  it('reports the bytes each step moves', () => {
    expect(syncStepBytes(upload(LOG, 5, 12))).toBe(7);
    expect(syncStepBytes(download(LOG, 0, 12))).toBe(12);
    expect(
      syncStepBytes({ kind: 'copy-whole', path: ASSET, direction: 'to-local', sizeBytes: 9 }),
    ).toBe(9);
    expect(syncStepBytes({ kind: 'remove-local', path: LOG })).toBe(0);
    expect(syncStepBytes({ kind: 'remove-remote', path: LOG })).toBe(0);
  });
});
