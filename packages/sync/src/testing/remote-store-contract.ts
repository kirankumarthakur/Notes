import { assetPath, hashAsset, MANIFEST_PATH } from '@inkleaf/storage';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RemoteStore } from '../remote-store';
import {
  OffsetMismatchError,
  RemoteNotebookMissingError,
  RemoteRejectedError,
} from '../remote-store';

/** One store over a notebook that has not been created yet, and how to dispose of it. */
export interface RemoteStoreUnderTest {
  readonly store: RemoteStore;
  /** Releases whatever the adapter holds (servers, temporary directories). */
  readonly dispose?: () => Promise<void>;
}

const INDEX_SEGMENT = 'index/0123456789abcdef-000001-abcdefgh.ilog';
const PAGE_SEGMENT = 'pages/zyxwvtsrqpnmkjhg/0123456789abcdef-000002-00000000.ilog';
const PAGE_SNAPSHOT = 'pages/zyxwvtsrqpnmkjhg/0123456789abcdef-000003-11111111.isnap';

const INVALID_PATHS = [
  '',
  '/absolute',
  'trailing/',
  'double//slash',
  'a/./b',
  '../escape',
  'a/../../escape',
  'back\\slash',
];

const HIDDEN_PATHS = [
  '.hidden',
  'index/.0123456789abcdef-000001-abcdefgh.ilog',
  `${INDEX_SEGMENT}.tmp`,
  '.git/config',
];

const sequentialBytes = (length: number, start = 0): Uint8Array =>
  Uint8Array.from({ length }, (_, index) => (start + index) % 251);

const textBytes = (text: string): Uint8Array => new TextEncoder().encode(text);

/**
 * The behaviour every {@link RemoteStore} adapter must have. Each adapter's test file calls this
 * once; the sync engine and the simulation rely on nothing beyond what is pinned here.
 */
export function describeRemoteStoreContract(
  adapterName: string,
  createStore: () => Promise<RemoteStoreUnderTest>,
): void {
  describe(`${adapterName} — RemoteStore contract`, () => {
    let underTest: RemoteStoreUnderTest;
    let store: RemoteStore;

    beforeEach(async () => {
      underTest = await createStore();
      store = underTest.store;
    });

    afterEach(async () => {
      await underTest.dispose?.();
    });

    const listSorted = async (): Promise<{ path: string; size: number }[]> =>
      (await store.list())
        .map((entry) => ({ path: entry.path, size: entry.size }))
        .sort((left, right) => (left.path < right.path ? -1 : 1));

    describe('before the notebook is created', () => {
      it('has no files to read and nothing to remove', async () => {
        expect(await store.read(INDEX_SEGMENT)).toBeNull();
        expect(await store.read(INDEX_SEGMENT, { offset: 2, length: 2 })).toBeNull();
        await expect(store.remove(INDEX_SEGMENT)).resolves.toBeUndefined();
      });

      it('rejects listing and writing with RemoteNotebookMissingError', async () => {
        await expect(store.list()).rejects.toBeInstanceOf(RemoteNotebookMissingError);
        await expect(store.append(INDEX_SEGMENT, 0, sequentialBytes(4))).rejects.toBeInstanceOf(
          RemoteNotebookMissingError,
        );
        await expect(store.writeWhole(MANIFEST_PATH, textBytes('{}'))).rejects.toBeInstanceOf(
          RemoteNotebookMissingError,
        );
      });
    });

    describe('ensureNotebook', () => {
      it('creates an empty notebook', async () => {
        await store.ensureNotebook();
        expect(await store.list()).toEqual([]);
      });

      it('is idempotent and keeps existing files', async () => {
        await store.ensureNotebook();
        await store.append(INDEX_SEGMENT, 0, sequentialBytes(8));
        await store.ensureNotebook();
        expect(await listSorted()).toEqual([{ path: INDEX_SEGMENT, size: 8 }]);
      });
    });

    describe('in a created notebook', () => {
      beforeEach(async () => {
        await store.ensureNotebook();
      });

      describe('append', () => {
        it('creates a file at offset 0 and resolves with its size', async () => {
          expect(await store.append(INDEX_SEGMENT, 0, sequentialBytes(10))).toBe(10);
          expect(await store.read(INDEX_SEGMENT)).toEqual(sequentialBytes(10));
        });

        it('appends at the current size', async () => {
          await store.append(PAGE_SEGMENT, 0, sequentialBytes(10));
          expect(await store.append(PAGE_SEGMENT, 10, sequentialBytes(5, 10))).toBe(15);
          expect(await store.read(PAGE_SEGMENT)).toEqual(sequentialBytes(15));
        });

        it('rejects an offset below the size with the actual size and writes nothing', async () => {
          await store.append(INDEX_SEGMENT, 0, sequentialBytes(10));
          const failure = await store.append(INDEX_SEGMENT, 4, sequentialBytes(3)).catch(
            (error: unknown) => error,
          );
          expect(failure).toBeInstanceOf(OffsetMismatchError);
          expect(failure).toMatchObject({ path: INDEX_SEGMENT, expectedOffset: 4, actualSize: 10 });
          expect(await store.read(INDEX_SEGMENT)).toEqual(sequentialBytes(10));
        });

        it('rejects an offset beyond the size, also for a file that does not exist', async () => {
          await store.append(INDEX_SEGMENT, 0, sequentialBytes(10));
          await expect(store.append(INDEX_SEGMENT, 11, sequentialBytes(1))).rejects.toMatchObject({
            name: 'OffsetMismatchError',
            actualSize: 10,
          });
          await expect(store.append(PAGE_SEGMENT, 3, sequentialBytes(1))).rejects.toMatchObject({
            name: 'OffsetMismatchError',
            actualSize: 0,
          });
          expect(await store.read(PAGE_SEGMENT)).toBeNull();
        });

        it('makes a repeated request harmless', async () => {
          await store.append(INDEX_SEGMENT, 0, sequentialBytes(6));
          await expect(store.append(INDEX_SEGMENT, 0, sequentialBytes(6))).rejects.toMatchObject({
            name: 'OffsetMismatchError',
            actualSize: 6,
          });
          expect(await store.read(INDEX_SEGMENT)).toEqual(sequentialBytes(6));
        });

        it('lets exactly one of several concurrent appends at one offset win', async () => {
          await store.append(INDEX_SEGMENT, 0, sequentialBytes(4));
          const outcomes = await Promise.allSettled(
            [1, 2, 3, 4, 5].map((value) =>
              store.append(INDEX_SEGMENT, 4, Uint8Array.from([value, value])),
            ),
          );
          const fulfilled = outcomes.filter((outcome) => outcome.status === 'fulfilled');
          expect(fulfilled).toHaveLength(1);
          for (const outcome of outcomes) {
            if (outcome.status === 'rejected') {
              expect(outcome.reason).toBeInstanceOf(OffsetMismatchError);
              expect(outcome.reason).toMatchObject({ actualSize: 6 });
            }
          }
          expect((await store.read(INDEX_SEGMENT))?.length).toBe(6);
        });

        it('accepts an empty append at the current size', async () => {
          await store.append(INDEX_SEGMENT, 0, sequentialBytes(4));
          expect(await store.append(INDEX_SEGMENT, 4, new Uint8Array(0))).toBe(4);
        });

        it('carries arbitrary binary content', async () => {
          const bytes = Uint8Array.from({ length: 512 }, (_, index) => index % 256);
          await store.append(PAGE_SNAPSHOT, 0, bytes);
          expect(await store.read(PAGE_SNAPSHOT)).toEqual(bytes);
        });

        it('accepts only segment files', async () => {
          const asset = sequentialBytes(20);
          const paths = [
            MANIFEST_PATH,
            assetPath(await hashAsset(asset)),
            'notes.txt',
            'index/readme.ilog',
            'pages/zyxwvtsrqpnmkjhg/nested/0123456789abcdef-000002-00000000.ilog',
          ];
          for (const path of paths) {
            await expect(store.append(path, 0, asset)).rejects.toBeInstanceOf(
              RemoteRejectedError,
            );
          }
          expect(await store.list()).toEqual([]);
        });
      });

      describe('read', () => {
        beforeEach(async () => {
          await store.append(INDEX_SEGMENT, 0, sequentialBytes(100));
        });

        it('returns null for a file that does not exist', async () => {
          expect(await store.read(PAGE_SEGMENT)).toBeNull();
          expect(await store.read(PAGE_SEGMENT, { offset: 3, length: 2 })).toBeNull();
          expect(await store.read(PAGE_SEGMENT, { offset: 0, length: 0 })).toBeNull();
        });

        it('returns exactly the requested range', async () => {
          expect(await store.read(INDEX_SEGMENT, { offset: 10, length: 5 })).toEqual(
            sequentialBytes(5, 10),
          );
          expect(await store.read(INDEX_SEGMENT, { offset: 90 })).toEqual(sequentialBytes(10, 90));
          expect(await store.read(INDEX_SEGMENT, { length: 4 })).toEqual(sequentialBytes(4));
          expect(await store.read(INDEX_SEGMENT, {})).toEqual(sequentialBytes(100));
        });

        it('clamps a range that runs past the end', async () => {
          expect(await store.read(INDEX_SEGMENT, { offset: 95, length: 50 })).toEqual(
            sequentialBytes(5, 95),
          );
        });

        it('yields nothing at or past the end, and for a zero-length range', async () => {
          expect(await store.read(INDEX_SEGMENT, { offset: 100 })).toEqual(new Uint8Array(0));
          expect(await store.read(INDEX_SEGMENT, { offset: 100, length: 5 })).toEqual(
            new Uint8Array(0),
          );
          expect(await store.read(INDEX_SEGMENT, { offset: 500 })).toEqual(new Uint8Array(0));
          expect(await store.read(INDEX_SEGMENT, { offset: 10, length: 0 })).toEqual(
            new Uint8Array(0),
          );
        });
      });

      describe('writeWhole', () => {
        it('publishes an asset whose bytes match its name', async () => {
          const bytes = sequentialBytes(3000);
          const path = assetPath(await hashAsset(bytes));
          await store.writeWhole(path, bytes);
          expect(await store.read(path)).toEqual(bytes);
          expect(await listSorted()).toEqual([{ path, size: 3000 }]);
        });

        it('rejects an asset whose bytes do not match its name and publishes nothing', async () => {
          const path = assetPath(await hashAsset(sequentialBytes(3000)));
          await expect(store.writeWhole(path, sequentialBytes(2999))).rejects.toBeInstanceOf(
            RemoteRejectedError,
          );
          expect(await store.read(path)).toBeNull();
          expect(await store.list()).toEqual([]);
        });

        it('accepts the same asset again', async () => {
          const bytes = sequentialBytes(64);
          const path = assetPath(await hashAsset(bytes));
          await store.writeWhole(path, bytes);
          await store.writeWhole(path, bytes);
          expect(await store.read(path)).toEqual(bytes);
        });

        it('writes the manifest once: the same bytes again are fine, others are rejected', async () => {
          const manifest = textBytes('{"format":"inkleaf-notebook"}\n');
          await store.writeWhole(MANIFEST_PATH, manifest);
          await store.writeWhole(MANIFEST_PATH, manifest);
          await expect(
            store.writeWhole(MANIFEST_PATH, textBytes('{"format":"something-else"}\n')),
          ).rejects.toBeInstanceOf(RemoteRejectedError);
          expect(await store.read(MANIFEST_PATH)).toEqual(manifest);
        });

        it('accepts nothing but the manifest and assets, so a segment is never replaced', async () => {
          await store.append(INDEX_SEGMENT, 0, sequentialBytes(10));
          for (const path of [INDEX_SEGMENT, PAGE_SNAPSHOT, 'notes.txt', 'assets/ab/short']) {
            await expect(store.writeWhole(path, sequentialBytes(2))).rejects.toBeInstanceOf(
              RemoteRejectedError,
            );
          }
          expect(await store.read(INDEX_SEGMENT)).toEqual(sequentialBytes(10));
        });
      });

      describe('remove', () => {
        it('deletes a file', async () => {
          await store.append(INDEX_SEGMENT, 0, sequentialBytes(10));
          await store.append(PAGE_SEGMENT, 0, sequentialBytes(5));
          await store.remove(INDEX_SEGMENT);
          expect(await store.read(INDEX_SEGMENT)).toBeNull();
          expect(await listSorted()).toEqual([{ path: PAGE_SEGMENT, size: 5 }]);
        });

        it('is not an error for a missing file', async () => {
          await expect(store.remove(INDEX_SEGMENT)).resolves.toBeUndefined();
          await expect(store.remove('unknown/thing.bin')).resolves.toBeUndefined();
        });

        it('lets the path be created again from offset 0', async () => {
          await store.append(INDEX_SEGMENT, 0, sequentialBytes(10));
          await store.remove(INDEX_SEGMENT);
          expect(await store.append(INDEX_SEGMENT, 0, sequentialBytes(3))).toBe(3);
        });
      });

      describe('list', () => {
        it('lists every file with its size', async () => {
          const asset = sequentialBytes(77);
          const assetFilePath = assetPath(await hashAsset(asset));
          await store.append(INDEX_SEGMENT, 0, sequentialBytes(10));
          await store.append(PAGE_SEGMENT, 0, sequentialBytes(20));
          await store.append(PAGE_SNAPSHOT, 0, sequentialBytes(30));
          await store.writeWhole(assetFilePath, asset);
          await store.writeWhole(MANIFEST_PATH, textBytes('{}'));
          expect(await listSorted()).toEqual(
            [
              { path: INDEX_SEGMENT, size: 10 },
              { path: PAGE_SEGMENT, size: 20 },
              { path: PAGE_SNAPSHOT, size: 30 },
              { path: assetFilePath, size: 77 },
              { path: MANIFEST_PATH, size: 2 },
            ].sort((left, right) => (left.path < right.path ? -1 : 1)),
          );
        });
      });

      describe('paths', () => {
        it.each(INVALID_PATHS)('rejects the invalid path %j everywhere', async (path) => {
          await expect(store.read(path)).rejects.toBeInstanceOf(RemoteRejectedError);
          await expect(store.append(path, 0, sequentialBytes(1))).rejects.toBeInstanceOf(
            RemoteRejectedError,
          );
          await expect(store.writeWhole(path, sequentialBytes(1))).rejects.toBeInstanceOf(
            RemoteRejectedError,
          );
          await expect(store.remove(path)).rejects.toBeInstanceOf(RemoteRejectedError);
        });

        it.each(HIDDEN_PATHS)('rejects the hidden path %j everywhere', async (path) => {
          await expect(store.read(path)).rejects.toBeInstanceOf(RemoteRejectedError);
          await expect(store.append(path, 0, sequentialBytes(1))).rejects.toBeInstanceOf(
            RemoteRejectedError,
          );
          await expect(store.writeWhole(path, sequentialBytes(1))).rejects.toBeInstanceOf(
            RemoteRejectedError,
          );
          await expect(store.remove(path)).rejects.toBeInstanceOf(RemoteRejectedError);
        });
      });
    });
  });
}
