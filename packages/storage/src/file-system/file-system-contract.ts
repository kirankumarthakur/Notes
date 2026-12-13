import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { NotebookFileSystem } from './notebook-file-system';
import { InvalidPathError, SizeMismatchError } from './notebook-file-system';

/** One adapter instance over fresh, empty storage, and how to dispose of it. */
export interface FileSystemUnderTest {
  readonly fileSystem: NotebookFileSystem;
  /** Releases whatever the adapter holds (connections, temporary directories). */
  readonly dispose?: () => Promise<void>;
}

const bytesOf = (...values: number[]): Uint8Array => Uint8Array.from(values);

const sequentialBytes = (length: number, start = 0): Uint8Array =>
  Uint8Array.from({ length }, (_, index) => (start + index) % 251);

const INVALID_PATHS = [
  '',
  '/absolute',
  'trailing/',
  'double//slash',
  './relative',
  'a/./b',
  '../escape',
  'a/../../escape',
  'back\\slash',
  'nul\0byte',
];

/**
 * The behaviour every {@link NotebookFileSystem} adapter must have. Each adapter's test file
 * calls this once; an adapter that passes can stand in for any other.
 */
export function describeFileSystemContract(
  adapterName: string,
  createFileSystem: () => Promise<FileSystemUnderTest>,
): void {
  describe(`${adapterName} — NotebookFileSystem contract`, () => {
    let underTest: FileSystemUnderTest;
    let fileSystem: NotebookFileSystem;

    beforeEach(async () => {
      underTest = await createFileSystem();
      fileSystem = underTest.fileSystem;
    });

    afterEach(async () => {
      await underTest.dispose?.();
    });

    const listPaths = async (prefix: string): Promise<string[]> =>
      (await fileSystem.list(prefix)).map((entry) => entry.path).sort();

    describe('read', () => {
      it('returns null for a file that does not exist', async () => {
        expect(await fileSystem.read('missing.bin')).toBeNull();
        expect(await fileSystem.read('no/such/directory/file.bin')).toBeNull();
        expect(await fileSystem.read('missing.bin', { offset: 3, length: 2 })).toBeNull();
      });

      it('returns the whole file without a range', async () => {
        await fileSystem.append('pages/a/one.ilog', sequentialBytes(1000));
        expect(await fileSystem.read('pages/a/one.ilog')).toEqual(sequentialBytes(1000));
      });

      it('returns exactly the requested range', async () => {
        await fileSystem.append('file.bin', sequentialBytes(100));
        expect(await fileSystem.read('file.bin', { offset: 10, length: 5 })).toEqual(
          sequentialBytes(5, 10),
        );
        expect(await fileSystem.read('file.bin', { offset: 90 })).toEqual(sequentialBytes(10, 90));
        expect(await fileSystem.read('file.bin', { length: 4 })).toEqual(sequentialBytes(4));
        expect(await fileSystem.read('file.bin', { offset: 0, length: 0 })).toEqual(bytesOf());
      });

      it('clamps a range that runs past the end and yields nothing at or past it', async () => {
        await fileSystem.append('file.bin', sequentialBytes(10));
        expect(await fileSystem.read('file.bin', { offset: 8, length: 50 })).toEqual(
          sequentialBytes(2, 8),
        );
        expect(await fileSystem.read('file.bin', { offset: 10 })).toEqual(bytesOf());
        expect(await fileSystem.read('file.bin', { offset: 500, length: 3 })).toEqual(bytesOf());
      });

      it('reads ranges that span several appends', async () => {
        for (let index = 0; index < 20; index += 1) {
          await fileSystem.append('log.ilog', sequentialBytes(7, index * 7));
        }
        expect(await fileSystem.read('log.ilog')).toEqual(sequentialBytes(140));
        expect(await fileSystem.read('log.ilog', { offset: 5, length: 100 })).toEqual(
          sequentialBytes(100, 5),
        );
        expect(await fileSystem.read('log.ilog', { offset: 139, length: 1 })).toEqual(
          sequentialBytes(1, 139),
        );
      });

      it('returns bytes the caller may modify without changing the file', async () => {
        await fileSystem.append('file.bin', bytesOf(1, 2, 3));
        const firstRead = await fileSystem.read('file.bin');
        firstRead?.fill(9);
        expect(await fileSystem.read('file.bin')).toEqual(bytesOf(1, 2, 3));
      });
    });

    describe('append', () => {
      it('creates the file and its parent directories and returns the new size', async () => {
        expect(await fileSystem.append('pages/p1/a.ilog', bytesOf(1, 2, 3))).toBe(3);
        expect(await fileSystem.append('pages/p1/a.ilog', bytesOf(4, 5))).toBe(5);
        expect(await fileSystem.read('pages/p1/a.ilog')).toEqual(bytesOf(1, 2, 3, 4, 5));
      });

      it('creates an empty file when appending nothing to a missing path', async () => {
        expect(await fileSystem.append('empty.bin', bytesOf())).toBe(0);
        expect(await fileSystem.read('empty.bin')).toEqual(bytesOf());
        expect(await fileSystem.list('')).toEqual([{ path: 'empty.bin', size: 0 }]);
      });

      it('does not keep a reference to the caller’s buffer', async () => {
        const buffer = bytesOf(1, 2, 3);
        await fileSystem.append('file.bin', buffer);
        buffer.fill(0);
        expect(await fileSystem.read('file.bin')).toEqual(bytesOf(1, 2, 3));
      });

      it('appends only the viewed part of a larger buffer', async () => {
        const backing = sequentialBytes(32);
        await fileSystem.append('file.bin', backing.subarray(8, 12));
        expect(await fileSystem.read('file.bin')).toEqual(sequentialBytes(4, 8));
      });

      it('applies concurrent appends to one path in call order', async () => {
        const appends = Array.from({ length: 25 }, (_, index) =>
          fileSystem.append('ordered.ilog', bytesOf(index)),
        );
        const sizes = await Promise.all(appends);
        expect(sizes).toEqual(Array.from({ length: 25 }, (_, index) => index + 1));
        expect(await fileSystem.read('ordered.ilog')).toEqual(sequentialBytes(25));
      });

      it('accepts a compare-and-append whose expected size matches', async () => {
        expect(await fileSystem.append('cas.ilog', bytesOf(1, 2), { expectedSize: 0 })).toBe(2);
        expect(await fileSystem.append('cas.ilog', bytesOf(3), { expectedSize: 2 })).toBe(3);
        expect(await fileSystem.read('cas.ilog')).toEqual(bytesOf(1, 2, 3));
      });

      it('rejects a compare-and-append on a size mismatch and writes nothing', async () => {
        await fileSystem.append('cas.ilog', bytesOf(1, 2, 3));
        const rejection = await fileSystem
          .append('cas.ilog', bytesOf(9), { expectedSize: 2 })
          .catch((error: unknown) => error);
        expect(rejection).toBeInstanceOf(SizeMismatchError);
        expect(rejection).toMatchObject({ path: 'cas.ilog', expectedSize: 2, actualSize: 3 });
        expect(await fileSystem.read('cas.ilog')).toEqual(bytesOf(1, 2, 3));
      });

      it('treats a missing file as size 0 for compare-and-append', async () => {
        const rejection = await fileSystem
          .append('absent.ilog', bytesOf(9), { expectedSize: 4 })
          .catch((error: unknown) => error);
        expect(rejection).toBeInstanceOf(SizeMismatchError);
        expect(rejection).toMatchObject({ expectedSize: 4, actualSize: 0 });
        expect(await fileSystem.read('absent.ilog')).toBeNull();
      });

      it('lets exactly one of several racing compare-and-appends win', async () => {
        await fileSystem.append('race.ilog', bytesOf(0));
        const outcomes = await Promise.allSettled(
          [1, 2, 3, 4].map((value) =>
            fileSystem.append('race.ilog', bytesOf(value), { expectedSize: 1 }),
          ),
        );
        expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
        for (const outcome of outcomes) {
          if (outcome.status === 'rejected') {
            expect(outcome.reason).toBeInstanceOf(SizeMismatchError);
          }
        }
        expect(await fileSystem.read('race.ilog')).toEqual(bytesOf(0, 1));
      });

      it('keeps appends to different paths independent', async () => {
        await Promise.all([
          fileSystem.append('pages/a/x.ilog', bytesOf(1)),
          fileSystem.append('pages/b/x.ilog', bytesOf(2)),
          fileSystem.append('pages/a/y.ilog', bytesOf(3)),
        ]);
        expect(await fileSystem.read('pages/a/x.ilog')).toEqual(bytesOf(1));
        expect(await fileSystem.read('pages/b/x.ilog')).toEqual(bytesOf(2));
        expect(await fileSystem.read('pages/a/y.ilog')).toEqual(bytesOf(3));
      });
    });

    describe('writeAtomic', () => {
      it('creates a file with its parent directories', async () => {
        await fileSystem.writeAtomic('assets/ab/blob', sequentialBytes(300));
        expect(await fileSystem.read('assets/ab/blob')).toEqual(sequentialBytes(300));
        expect(await fileSystem.list('')).toEqual([{ path: 'assets/ab/blob', size: 300 }]);
      });

      it('replaces existing content, including longer content', async () => {
        await fileSystem.append('file.bin', sequentialBytes(500));
        await fileSystem.writeAtomic('file.bin', bytesOf(7, 8));
        expect(await fileSystem.read('file.bin')).toEqual(bytesOf(7, 8));
        expect(await fileSystem.list('file.bin')).toEqual([{ path: 'file.bin', size: 2 }]);
      });

      it('can be appended to afterwards', async () => {
        await fileSystem.writeAtomic('file.bin', bytesOf(1));
        expect(await fileSystem.append('file.bin', bytesOf(2), { expectedSize: 1 })).toBe(2);
        expect(await fileSystem.read('file.bin')).toEqual(bytesOf(1, 2));
      });

      it('never shows a reader a mixture of old and new content', async () => {
        const oldContent = new Uint8Array(4096).fill(1);
        const newContent = new Uint8Array(4096).fill(2);
        await fileSystem.writeAtomic('file.bin', oldContent);
        const write = fileSystem.writeAtomic('file.bin', newContent);
        const reads = await Promise.all(
          Array.from({ length: 8 }, () => fileSystem.read('file.bin')),
        );
        await write;
        for (const bytes of reads) {
          expect(bytes).not.toBeNull();
          const distinctValues = new Set(bytes);
          expect(distinctValues.size).toBe(1);
          expect(bytes).toHaveLength(4096);
        }
        expect(await fileSystem.read('file.bin')).toEqual(newContent);
      });

      it('leaves no temporary file visible', async () => {
        await fileSystem.writeAtomic('inkleaf.json', bytesOf(1));
        await fileSystem.writeAtomic('inkleaf.json', bytesOf(2));
        expect(await listPaths('')).toEqual(['inkleaf.json']);
      });
    });

    describe('remove', () => {
      it('deletes a file', async () => {
        await fileSystem.append('pages/a/x.ilog', bytesOf(1));
        await fileSystem.append('pages/a/y.ilog', bytesOf(2));
        await fileSystem.remove('pages/a/x.ilog');
        expect(await fileSystem.read('pages/a/x.ilog')).toBeNull();
        expect(await listPaths('')).toEqual(['pages/a/y.ilog']);
      });

      it('is not an error for a missing file or directory', async () => {
        await expect(fileSystem.remove('missing.bin')).resolves.toBeUndefined();
        await expect(fileSystem.remove('no/such/directory/file')).resolves.toBeUndefined();
      });

      it('lets the path be created again from empty', async () => {
        await fileSystem.append('pages/a/x.ilog', bytesOf(1, 2, 3));
        await fileSystem.remove('pages/a/x.ilog');
        expect(await fileSystem.append('pages/a/x.ilog', bytesOf(4), { expectedSize: 0 })).toBe(1);
        expect(await fileSystem.read('pages/a/x.ilog')).toEqual(bytesOf(4));
      });
    });

    describe('list', () => {
      beforeEach(async () => {
        await fileSystem.append('inkleaf.json', bytesOf(1));
        await fileSystem.append('index/a.ilog', bytesOf(1, 2));
        await fileSystem.append('pages/abc/one.ilog', bytesOf(1, 2, 3));
        await fileSystem.append('pages/abc/two.isnap', bytesOf(1, 2, 3, 4));
        await fileSystem.append('pages/abd/one.ilog', bytesOf(1, 2, 3, 4, 5));
      });

      it('lists every file recursively for the empty prefix, with sizes', async () => {
        const entries = await fileSystem.list('');
        expect(entries.sort((left, right) => left.path.localeCompare(right.path))).toEqual([
          { path: 'index/a.ilog', size: 2 },
          { path: 'inkleaf.json', size: 1 },
          { path: 'pages/abc/one.ilog', size: 3 },
          { path: 'pages/abc/two.isnap', size: 4 },
          { path: 'pages/abd/one.ilog', size: 5 },
        ]);
      });

      it('filters by path prefix, whether or not the prefix ends at a directory', async () => {
        expect(await listPaths('pages/')).toEqual([
          'pages/abc/one.ilog',
          'pages/abc/two.isnap',
          'pages/abd/one.ilog',
        ]);
        expect(await listPaths('pages/abc/')).toEqual([
          'pages/abc/one.ilog',
          'pages/abc/two.isnap',
        ]);
        expect(await listPaths('pages/ab')).toEqual([
          'pages/abc/one.ilog',
          'pages/abc/two.isnap',
          'pages/abd/one.ilog',
        ]);
        expect(await listPaths('pages/abc/one.ilog')).toEqual(['pages/abc/one.ilog']);
        expect(await listPaths('in')).toEqual(['index/a.ilog', 'inkleaf.json']);
      });

      it('returns nothing for a prefix that matches no file', async () => {
        expect(await fileSystem.list('assets/')).toEqual([]);
        expect(await fileSystem.list('pages/zzz/deeper/')).toEqual([]);
      });

      it('reports sizes as files grow', async () => {
        await fileSystem.append('index/a.ilog', bytesOf(3, 4, 5));
        expect(await fileSystem.list('index/')).toEqual([{ path: 'index/a.ilog', size: 5 }]);
      });
    });

    describe('hidden files', () => {
      it('never lists dot-files or *.tmp files, but still stores them', async () => {
        await fileSystem.append('assets/ab/blob.tmp', bytesOf(1, 2));
        await fileSystem.append('.hidden', bytesOf(3));
        await fileSystem.append('pages/abc/.partial', bytesOf(4));
        await fileSystem.append('.cache/entry', bytesOf(5));
        await fileSystem.append('pages/abc/real.ilog', bytesOf(6));

        expect(await listPaths('')).toEqual(['pages/abc/real.ilog']);
        expect(await listPaths('assets/')).toEqual([]);
        expect(await fileSystem.read('assets/ab/blob.tmp')).toEqual(bytesOf(1, 2));
        expect(await fileSystem.read('.hidden')).toEqual(bytesOf(3));

        await fileSystem.remove('assets/ab/blob.tmp');
        expect(await fileSystem.read('assets/ab/blob.tmp')).toBeNull();
      });
    });

    describe('path validation', () => {
      it.each(INVALID_PATHS)('rejects the path %j in every operation', async (path) => {
        await expect(fileSystem.read(path)).rejects.toBeInstanceOf(InvalidPathError);
        await expect(fileSystem.append(path, bytesOf(1))).rejects.toBeInstanceOf(InvalidPathError);
        await expect(fileSystem.writeAtomic(path, bytesOf(1))).rejects.toBeInstanceOf(
          InvalidPathError,
        );
        await expect(fileSystem.remove(path)).rejects.toBeInstanceOf(InvalidPathError);
        expect(await fileSystem.list('')).toEqual([]);
      });

      it.each(['/pages', '../', 'a//b', 'a/../b/', 'a\\b'])(
        'rejects the listing prefix %j',
        async (prefix) => {
          await expect(fileSystem.list(prefix)).rejects.toBeInstanceOf(InvalidPathError);
        },
      );

      it('rejects a negative or fractional range and expected size', async () => {
        await fileSystem.append('file.bin', bytesOf(1, 2, 3));
        await expect(fileSystem.read('file.bin', { offset: -1 })).rejects.toBeInstanceOf(
          RangeError,
        );
        await expect(fileSystem.read('file.bin', { length: 1.5 })).rejects.toBeInstanceOf(
          RangeError,
        );
        await expect(
          fileSystem.append('file.bin', bytesOf(4), { expectedSize: -3 }),
        ).rejects.toBeInstanceOf(RangeError);
        expect(await fileSystem.read('file.bin')).toEqual(bytesOf(1, 2, 3));
      });
    });

    describe('larger files', () => {
      it('round-trips a megabyte written in uneven pieces and read in ranges', async () => {
        const content = sequentialBytes(1_000_003);
        let written = 0;
        let pieceLength = 1;
        while (written < content.length) {
          const piece = content.subarray(written, written + pieceLength);
          written = await fileSystem.append('big.isnap', piece, { expectedSize: written });
          pieceLength = Math.min(pieceLength * 7 + 13, 300_000);
        }
        expect(written).toBe(content.length);
        expect(await fileSystem.read('big.isnap')).toEqual(content);
        expect(await fileSystem.read('big.isnap', { offset: 123_456, length: 200_000 })).toEqual(
          content.subarray(123_456, 323_456),
        );
      });
    });
  });
}
