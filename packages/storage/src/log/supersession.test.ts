import { describe, expect, it } from 'vitest';
import { concatBytes } from '../file-system/file-system-paths';
import { MemoryFileSystem } from '../file-system/memory-file-system';
import { CountingFileSystem } from '../testing/counting-file-system';
import {
  createSegmentDecoderState,
  decodeSegment,
  encodeSealRecord,
  encodeSegmentHeader,
  encodeSupersedesRecord,
  encodeUpdateRecord,
} from './segment-codec';
import {
  collectSupersedes,
  findSupersededFileNames,
  INITIAL_SUPERSEDES_PROGRESS,
  isCompleteSegment,
} from './supersession';
import { SupersessionScanner } from './supersession-scanner';

const PAGE = 'pages/0123456789abcdef';
const OTHER_PAGE = 'pages/fedcba9876543210';
const LOG_1 = 'aaaaaaaaaaaaaaaa-000001-00000001.ilog';
const LOG_2 = 'aaaaaaaaaaaaaaaa-000002-00000002.ilog';
const LOG_3 = 'aaaaaaaaaaaaaaaa-000004-00000004.ilog';
const SNAPSHOT_1 = 'aaaaaaaaaaaaaaaa-000003-00000003.isnap';
const SNAPSHOT_2 = 'aaaaaaaaaaaaaaaa-000005-00000005.isnap';

const update = encodeUpdateRecord(Uint8Array.of(1, 2, 3));

function snapshotBytes(supersededFileNames: readonly string[], isSealed = true): Uint8Array {
  return concatBytes([
    encodeSegmentHeader(),
    encodeSupersedesRecord(supersededFileNames),
    update,
    ...(isSealed ? [encodeSealRecord()] : []),
  ]);
}

const logBytes = concatBytes([encodeSegmentHeader(), update, encodeSealRecord()]);

describe('findSupersededFileNames', () => {
  it('collects what complete snapshots name', () => {
    expect(
      findSupersededFileNames([
        { fileName: SNAPSHOT_1, isComplete: true, supersededFileNames: [LOG_1, LOG_2] },
        { fileName: SNAPSHOT_2, isComplete: true, supersededFileNames: [SNAPSHOT_1, LOG_3] },
      ]),
    ).toEqual(new Set([LOG_1, LOG_2, SNAPSHOT_1, LOG_3]));
  });

  it('ignores a snapshot that is not complete', () => {
    expect(
      findSupersededFileNames([
        { fileName: SNAPSHOT_1, isComplete: false, supersededFileNames: [LOG_1, LOG_2] },
      ]),
    ).toEqual(new Set());
  });

  it('never lets a snapshot supersede itself', () => {
    expect(
      findSupersededFileNames([
        { fileName: SNAPSHOT_1, isComplete: true, supersededFileNames: [SNAPSHOT_1, LOG_1] },
      ]),
    ).toEqual(new Set([LOG_1]));
  });
});

describe('collectSupersedes', () => {
  const recordsOf = (bytes: Uint8Array) =>
    decodeSegment(bytes, createSegmentDecoderState()).records;

  it('gathers names from every SUPERSEDES record before the first UPDATE', () => {
    const bytes = concatBytes([
      encodeSegmentHeader(),
      encodeSupersedesRecord([LOG_1]),
      encodeSupersedesRecord([LOG_2]),
      update,
    ]);
    expect(collectSupersedes(INITIAL_SUPERSEDES_PROGRESS, recordsOf(bytes))).toEqual({
      supersededFileNames: [LOG_1, LOG_2],
      hasSeenUpdate: true,
    });
  });

  it('ignores a SUPERSEDES record that comes after an UPDATE, also across calls', () => {
    const bytes = concatBytes([encodeSegmentHeader(), update, encodeSupersedesRecord([LOG_1])]);
    expect(
      collectSupersedes(INITIAL_SUPERSEDES_PROGRESS, recordsOf(bytes)).supersededFileNames,
    ).toEqual([]);
    const afterUpdate = collectSupersedes(
      INITIAL_SUPERSEDES_PROGRESS,
      recordsOf(concatBytes([encodeSegmentHeader(), update])),
    );
    const later = decodeSegment(encodeSupersedesRecord([LOG_1]), {
      ...createSegmentDecoderState(),
      isHeaderDecoded: true,
      consumedOffset: 8 + update.length,
    }).records;
    expect(collectSupersedes(afterUpdate, later).supersededFileNames).toEqual([]);
  });
});

describe('isCompleteSegment', () => {
  it('requires a valid SEAL and nothing unreadable', () => {
    const stateOf = (bytes: Uint8Array) => decodeSegment(bytes, createSegmentDecoderState()).state;
    expect(isCompleteSegment(stateOf(snapshotBytes([LOG_1])))).toBe(true);
    expect(isCompleteSegment(stateOf(snapshotBytes([LOG_1], false)))).toBe(false);
    expect(isCompleteSegment(stateOf(snapshotBytes([LOG_1]).subarray(0, 60)))).toBe(false);
    expect(isCompleteSegment(stateOf(concatBytes([snapshotBytes([LOG_1]), update])))).toBe(false);
    expect(isCompleteSegment(stateOf(new Uint8Array(0)))).toBe(false);
  });
});

describe('SupersessionScanner', () => {
  async function createStore(): Promise<MemoryFileSystem> {
    const fileSystem = new MemoryFileSystem();
    await fileSystem.append(`${PAGE}/${LOG_1}`, logBytes);
    await fileSystem.append(`${PAGE}/${LOG_2}`, logBytes);
    await fileSystem.append(`${PAGE}/${LOG_3}`, logBytes);
    await fileSystem.append(`${PAGE}/${SNAPSHOT_1}`, snapshotBytes([LOG_1, LOG_2]));
    await fileSystem.append(`${OTHER_PAGE}/${LOG_1}`, logBytes);
    await fileSystem.append(`index/${LOG_1}`, logBytes);
    await fileSystem.append('inkleaf.json', Uint8Array.of(1));
    return fileSystem;
  }

  it('finds superseded paths per directory, never across directories', async () => {
    const fileSystem = await createStore();
    const scanner = new SupersessionScanner(fileSystem);
    expect(await scanner.findSupersededPaths(await fileSystem.list(''))).toEqual(
      new Set([`${PAGE}/${LOG_1}`, `${PAGE}/${LOG_2}`]),
    );
    expect(scanner.isCompleteSnapshot(`${PAGE}/${SNAPSHOT_1}`)).toBe(true);
    expect(scanner.supersededFileNamesOf(`${PAGE}/${SNAPSHOT_1}`)).toEqual([LOG_1, LOG_2]);
    expect(scanner.isCompleteSnapshot(`${PAGE}/${LOG_1}`)).toBe(false);
  });

  it('reads only snapshots, and each complete snapshot only once', async () => {
    const fileSystem = await createStore();
    const counting = new CountingFileSystem(fileSystem);
    const scanner = new SupersessionScanner(counting);
    await scanner.findSupersededPaths(await fileSystem.list(''));
    expect(counting.readPaths).toEqual([`${PAGE}/${SNAPSHOT_1}`]);

    counting.resetCounts();
    await scanner.findSupersededPaths(await fileSystem.list(''));
    expect(counting.readCount).toBe(0);
  });

  it('does not report names that are not present', async () => {
    const fileSystem = await createStore();
    await fileSystem.remove(`${PAGE}/${LOG_1}`);
    const scanner = new SupersessionScanner(fileSystem);
    expect(await scanner.findSupersededPaths(await fileSystem.list(''))).toEqual(
      new Set([`${PAGE}/${LOG_2}`]),
    );
  });

  it('follows a snapshot that arrives in pieces, reading only the new bytes', async () => {
    const fileSystem = await createStore();
    const whole = snapshotBytes([SNAPSHOT_1, LOG_3]);
    const path = `${PAGE}/${SNAPSHOT_2}`;
    await fileSystem.append(path, whole.subarray(0, whole.length - 4));
    const counting = new CountingFileSystem(fileSystem);
    const scanner = new SupersessionScanner(counting);

    const before = await scanner.findSupersededPaths(await fileSystem.list(''));
    expect(before.has(`${PAGE}/${LOG_3}`)).toBe(false);
    expect(scanner.isCompleteSnapshot(path)).toBe(false);
    expect(scanner.supersededFileNamesOf(path)).toEqual([SNAPSHOT_1, LOG_3]);

    await fileSystem.append(path, whole.subarray(whole.length - 4));
    counting.resetCounts();
    const after = await scanner.findSupersededPaths(await fileSystem.list(''));
    expect(after).toEqual(
      new Set([
        `${PAGE}/${LOG_1}`,
        `${PAGE}/${LOG_2}`,
        `${PAGE}/${LOG_3}`,
        `${PAGE}/${SNAPSHOT_1}`,
      ]),
    );
    expect(counting.readPaths).toEqual([path]);
    expect(counting.bytesRead).toBe(encodeSealRecord().length);
  });

  it('ignores SUPERSEDES records in a log segment and snapshots outside document directories', async () => {
    const fileSystem = await createStore();
    await fileSystem.append(
      `${PAGE}/aaaaaaaaaaaaaaaa-000009-00000009.ilog`,
      concatBytes([encodeSegmentHeader(), encodeSupersedesRecord([LOG_3]), encodeSealRecord()]),
    );
    await fileSystem.append(`assets/${SNAPSHOT_2}`, snapshotBytes([LOG_3]));
    const scanner = new SupersessionScanner(fileSystem);
    const superseded = await scanner.findSupersededPaths(await fileSystem.list(''));
    expect(superseded.has(`${PAGE}/${LOG_3}`)).toBe(false);
  });

  it('forgets snapshots that are no longer listed', async () => {
    const fileSystem = await createStore();
    const scanner = new SupersessionScanner(fileSystem);
    await scanner.findSupersededPaths(await fileSystem.list(''));
    await fileSystem.remove(`${PAGE}/${SNAPSHOT_1}`);
    const entries = await fileSystem.list('');
    scanner.forgetExcept(entries);
    expect(scanner.isCompleteSnapshot(`${PAGE}/${SNAPSHOT_1}`)).toBe(false);
    expect(await scanner.findSupersededPaths(entries)).toEqual(new Set());
  });
});
