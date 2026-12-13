import {
  CountingFileSystem,
} from '@inkleaf/storage/testing';
import {
  encodeSealRecord,
  encodeSegmentHeader,
  encodeSupersedesRecord,
  encodeUpdateRecord,
  MemoryFileSystem,
} from '@inkleaf/storage';
import { describe, expect, it } from 'vitest';
import { SnapshotCatalog } from './snapshot-catalog';

const REPLICA = '0123456789abcdef';
const DIRECTORY = 'pages/pppppppppppppppp';
const LOG = `${REPLICA}-000001-aaaaaaaa.ilog`;
const LOG_2 = `${REPLICA}-000002-bbbbbbbb.ilog`;
const SNAPSHOT = `${DIRECTORY}/${REPLICA}-000003-cccccccc.isnap`;

function concat(...parts: Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

const snapshotBytes = (...supersededFileNames: string[]): Uint8Array =>
  concat(
    encodeSegmentHeader(),
    encodeSupersedesRecord(supersededFileNames),
    encodeUpdateRecord(Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8)),
    encodeSealRecord(),
  );

describe('SnapshotCatalog', () => {
  it('knows nothing before anything is read', () => {
    expect(new SnapshotCatalog(new MemoryFileSystem()).completeSnapshots()).toEqual([]);
  });

  it('reports a complete snapshot with its size and the paths it supersedes', async () => {
    const fileSystem = new MemoryFileSystem();
    const bytes = snapshotBytes(LOG, LOG_2);
    await fileSystem.append(SNAPSHOT, bytes);
    const catalog = new SnapshotCatalog(fileSystem);
    await catalog.refresh(await fileSystem.list(''));
    expect(catalog.completeSnapshots()).toEqual([
      {
        path: SNAPSHOT,
        sizeBytes: bytes.length,
        supersededPaths: [`${DIRECTORY}/${LOG}`, `${DIRECTORY}/${LOG_2}`],
      },
    ]);
  });

  it('does not report a snapshot until its SEAL has arrived, and reads only the new bytes', async () => {
    const inner = new MemoryFileSystem();
    const fileSystem = new CountingFileSystem(inner);
    const bytes = snapshotBytes(LOG);
    const catalog = new SnapshotCatalog(fileSystem);
    for (const cut of [5, 20, bytes.length - 1]) {
      const size = (await inner.list(SNAPSHOT))[0]?.size ?? 0;
      await inner.append(SNAPSHOT, bytes.slice(size, cut));
      await catalog.refresh(await inner.list(''));
      expect(catalog.completeSnapshots()).toEqual([]);
    }
    await inner.append(SNAPSHOT, bytes.slice(bytes.length - 1));
    fileSystem.resetCounts();
    await catalog.refresh(await inner.list(''));
    expect(catalog.completeSnapshots()).toHaveLength(1);
    expect(catalog.completeSnapshots()[0]?.sizeBytes).toBe(bytes.length);
    // Only from where decoding stopped: the last, incomplete record onwards.
    expect(fileSystem.bytesRead).toBeLessThan(bytes.length);
  });

  it('reads a snapshot it has already understood never again', async () => {
    const inner = new MemoryFileSystem();
    const fileSystem = new CountingFileSystem(inner);
    await inner.append(SNAPSHOT, snapshotBytes(LOG));
    const catalog = new SnapshotCatalog(fileSystem);
    await catalog.refresh(await inner.list(''));
    fileSystem.resetCounts();
    await catalog.refresh(await inner.list(''));
    await catalog.refresh([{ path: SNAPSHOT, size: 10_000 }]);
    expect(fileSystem.readCount).toBe(0);
  });

  it('records the real size even when the listing was taken before the snapshot finished', async () => {
    const fileSystem = new MemoryFileSystem();
    const bytes = snapshotBytes(LOG);
    await fileSystem.append(SNAPSHOT, bytes);
    const catalog = new SnapshotCatalog(fileSystem);
    await catalog.refresh([{ path: SNAPSHOT, size: 9 }]);
    expect(catalog.completeSnapshots()[0]?.sizeBytes).toBe(bytes.length);
  });

  it('ignores log segments, other files, corrupt snapshots and a snapshot naming itself', async () => {
    const fileSystem = new MemoryFileSystem();
    const selfNaming = `${DIRECTORY}/${REPLICA}-000004-dddddddd.isnap`;
    const corrupt = `${DIRECTORY}/${REPLICA}-000005-eeeeeeee.isnap`;
    const corruptBytes = snapshotBytes(LOG);
    corruptBytes[12] = (corruptBytes[12] ?? 0) ^ 0xff;
    await fileSystem.append(`${DIRECTORY}/${LOG}`, snapshotBytes(LOG_2));
    await fileSystem.append('notes.isnap', snapshotBytes(LOG));
    await fileSystem.append(corrupt, corruptBytes);
    await fileSystem.append(
      selfNaming,
      snapshotBytes(`${REPLICA}-000004-dddddddd.isnap`, LOG),
    );
    const catalog = new SnapshotCatalog(fileSystem);
    await catalog.refresh(await fileSystem.list(''));
    expect(catalog.completeSnapshots()).toEqual([
      {
        path: selfNaming,
        sizeBytes: (await fileSystem.read(selfNaming))?.length,
        supersededPaths: [`${DIRECTORY}/${LOG}`],
      },
    ]);
  });

  it('keeps what it learnt after the local copy is gone, until told to forget', async () => {
    const fileSystem = new MemoryFileSystem();
    await fileSystem.append(SNAPSHOT, snapshotBytes(LOG));
    const catalog = new SnapshotCatalog(fileSystem);
    await catalog.refresh(await fileSystem.list(''));
    await fileSystem.remove(SNAPSHOT);
    await catalog.refresh([]);
    expect(catalog.completeSnapshots()).toHaveLength(1);
    catalog.forgetExcept(new Set([SNAPSHOT]));
    expect(catalog.completeSnapshots()).toHaveLength(1);
    catalog.forgetExcept(new Set());
    expect(catalog.completeSnapshots()).toEqual([]);
  });

  it('tolerates a listed snapshot that has disappeared', async () => {
    const catalog = new SnapshotCatalog(new MemoryFileSystem());
    await catalog.refresh([{ path: SNAPSHOT, size: 50 }]);
    expect(catalog.completeSnapshots()).toEqual([]);
  });
});
