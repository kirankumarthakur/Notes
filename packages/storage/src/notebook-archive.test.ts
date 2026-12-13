import type { PageId } from '@inkleaf/core';
import { parseNotebookId, parseReplicaId } from '@inkleaf/core';
import { unzipSync, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { AssetStore } from './asset-store';
import { MemoryFileSystem } from './file-system/memory-file-system';
import { MemoryReplicaJournal } from './journal/memory-replica-journal';
import { MANIFEST_PATH, pageDirectory } from './layout';
import { DocumentLog } from './log/document-log';
import {
  exportNotebookArchive,
  importNotebookArchive,
  InvalidArchiveError,
} from './notebook-archive';
import {
  createNotebookManifest,
  encodeNotebookManifest,
  UnsupportedNotebookError,
} from './notebook-manifest';
import { GrowOnlySetDocument } from './testing/grow-only-set-document';
import { loadSetDocument } from './testing/log-test-support';

const PAGE = 'pppppppppppppppp' as PageId;
const NOTEBOOK_ID = parseNotebookId('0123456789abcdef');

async function createNotebook(): Promise<{ fileSystem: MemoryFileSystem; imageHash: string }> {
  const fileSystem = new MemoryFileSystem();
  await createNotebookManifest(fileSystem, {
    notebookId: NOTEBOOK_ID,
    now: () => Date.UTC(2026, 11, 13),
  });
  const journal = new MemoryReplicaJournal(parseReplicaId('rrrrrrrrrrrrrrrr'));
  for (const directory of ['index', pageDirectory(PAGE)]) {
    const log = new DocumentLog(fileSystem, journal, directory);
    const document = new GrowOnlySetDocument(`author of ${directory}`);
    document.onLocalUpdate((update) => log.append(update));
    document.add(`content of ${directory}`);
    document.add('more');
    await log.close();
  }
  const imageHash = await new AssetStore(fileSystem).put(
    Uint8Array.from({ length: 5000 }, (_, index) => index % 256),
  );
  return { fileSystem, imageHash };
}

async function contentOf(fileSystem: MemoryFileSystem): Promise<Record<string, Uint8Array>> {
  const content: Record<string, Uint8Array> = {};
  for (const entry of await fileSystem.list('')) {
    content[entry.path] = (await fileSystem.read(entry.path)) ?? new Uint8Array(0);
  }
  return content;
}

const rejectionOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => null,
    (error: unknown) => error,
  );

describe('notebook archive', () => {
  it('exports a zip of the folder and imports it into an empty location, byte for byte', async () => {
    const { fileSystem } = await createNotebook();
    const archive = await exportNotebookArchive(fileSystem);
    expect(Object.keys(unzipSync(archive)).sort()).toEqual(
      (await fileSystem.list('')).map((entry) => entry.path).sort(),
    );

    const restored = new MemoryFileSystem();
    const result = await importNotebookArchive(archive, restored);
    expect(result.manifest.notebookId).toBe(NOTEBOOK_ID);
    expect(result.skippedPaths).toEqual([]);
    expect(result.importedPaths.sort()).toEqual(Object.keys(await contentOf(fileSystem)).sort());
    expect(await contentOf(restored)).toEqual(await contentOf(fileSystem));

    const page = await loadSetDocument(restored, pageDirectory(PAGE));
    expect(page.values()).toEqual([`content of ${pageDirectory(PAGE)}`, 'more']);
  });

  it('exports the same bytes for the same notebook', async () => {
    const { fileSystem } = await createNotebook();
    expect(await exportNotebookArchive(fileSystem)).toEqual(
      await exportNotebookArchive(fileSystem),
    );
  });

  it('leaves files that are not part of the format out of the archive', async () => {
    const { fileSystem } = await createNotebook();
    await fileSystem.append('notes-to-self.txt', Uint8Array.of(1));
    await fileSystem.append(`${pageDirectory(PAGE)}/thumbnail.png`, Uint8Array.of(1));
    await fileSystem.append('assets/zz/not-a-hash', Uint8Array.of(1));
    await fileSystem.append('assets/ab/blob.tmp', Uint8Array.of(1));
    const names = Object.keys(unzipSync(await exportNotebookArchive(fileSystem)));
    expect(names).toHaveLength(4);
    expect(names.some((name) => name.includes('thumbnail') || name.includes('not-a-hash'))).toBe(
      false,
    );
  });

  it('refuses to export where there is no notebook', async () => {
    expect(await rejectionOf(exportNotebookArchive(new MemoryFileSystem()))).toBeInstanceOf(
      InvalidArchiveError,
    );
  });

  it.each([
    '../outside.ilog',
    'pages/../../outside',
    '/etc/passwd',
    'index/..\\..\\evil.ilog',
    'index//double.ilog',
    './inkleaf.json',
    'assets/ab/../../../escape',
  ])('rejects an archive containing the path %j and writes nothing', async (path) => {
    const { fileSystem } = await createNotebook();
    const files = unzipSync(await exportNotebookArchive(fileSystem));
    const archive = zipSync({ ...files, [path]: Uint8Array.of(1, 2, 3) });

    const target = new MemoryFileSystem();
    const rejection = await rejectionOf(importNotebookArchive(archive, target));
    expect(rejection).toBeInstanceOf(InvalidArchiveError);
    expect((rejection as Error).message).toContain(JSON.stringify(path));
    expect(target.totalBytes).toBe(0);
    expect(await target.list('')).toEqual([]);
  });

  it('rejects bytes that are not a zip, and a zip that is not a notebook', async () => {
    const target = new MemoryFileSystem();
    expect(
      await rejectionOf(importNotebookArchive(Uint8Array.of(1, 2, 3, 4), target)),
    ).toBeInstanceOf(InvalidArchiveError);
    expect(await rejectionOf(importNotebookArchive(new Uint8Array(0), target))).toBeInstanceOf(
      InvalidArchiveError,
    );
    const noManifest = zipSync({ 'index/whatever.txt': Uint8Array.of(1) });
    expect(await rejectionOf(importNotebookArchive(noManifest, target))).toBeInstanceOf(
      InvalidArchiveError,
    );
    const wrapped = zipSync({ 'My Notebook/inkleaf.json': Uint8Array.of(1) });
    expect(await rejectionOf(importNotebookArchive(wrapped, target))).toBeInstanceOf(
      InvalidArchiveError,
    );
    expect(await target.list('')).toEqual([]);
  });

  it('refuses an archive whose manifest this version must not open', async () => {
    const { fileSystem } = await createNotebook();
    const files = unzipSync(await exportNotebookArchive(fileSystem));
    const newer = new TextEncoder().encode(
      JSON.stringify({
        format: 'inkleaf-notebook',
        formatVersion: 2,
        notebookId: NOTEBOOK_ID,
        createdAt: '2027-01-01T00:00:00.000Z',
        encryption: null,
      }),
    );
    const target = new MemoryFileSystem();
    const rejection = await rejectionOf(
      importNotebookArchive(zipSync({ ...files, [MANIFEST_PATH]: newer }), target),
    );
    expect(rejection).toBeInstanceOf(UnsupportedNotebookError);
    expect(await target.list('')).toEqual([]);
  });

  it('skips entries that are not notebook files and assets that fail their hash', async () => {
    const { fileSystem, imageHash } = await createNotebook();
    const files = unzipSync(await exportNotebookArchive(fileSystem));
    const assetPathInArchive = `assets/${imageHash.slice(0, 2)}/${imageHash}`;
    const archive = zipSync({
      ...files,
      [assetPathInArchive]: Uint8Array.of(6, 6, 6),
      '__MACOSX/._inkleaf.json': Uint8Array.of(1),
      '.DS_Store': Uint8Array.of(1),
      'readme.txt': Uint8Array.of(1),
      'pages/': new Uint8Array(0),
    });
    const target = new MemoryFileSystem();
    const result = await importNotebookArchive(archive, target);
    expect(result.skippedPaths.sort()).toEqual(
      ['.DS_Store', '__MACOSX/._inkleaf.json', assetPathInArchive, 'readme.txt'].sort(),
    );
    const paths = (await target.list('')).map((entry) => entry.path);
    expect(paths).toHaveLength(3);
    expect(paths).not.toContain(assetPathInArchive);
  });

  it('merges into a partial copy of the same notebook without rewriting anything', async () => {
    const { fileSystem } = await createNotebook();
    const archive = await exportNotebookArchive(fileSystem);
    const original = await contentOf(fileSystem);

    // The target has the manifest, half of one segment, and a file the archive does not know.
    const partial = new MemoryFileSystem();
    const [segmentPath] = Object.keys(original).filter((path) => path.startsWith('pages/'));
    await partial.writeAtomic(MANIFEST_PATH, original[MANIFEST_PATH] ?? new Uint8Array(0));
    await partial.append(
      segmentPath ?? '',
      (original[segmentPath ?? ''] ?? new Uint8Array(0)).subarray(0, 20),
    );
    await partial.append(
      `${pageDirectory(PAGE)}/rrrrrrrrrrrrrrrr-000009-zzzzzzzz.ilog`,
      Uint8Array.of(9),
    );

    const result = await importNotebookArchive(archive, partial);
    expect(result.importedPaths).not.toContain(MANIFEST_PATH);
    const merged = await contentOf(partial);
    for (const [path, bytes] of Object.entries(original)) {
      expect(merged[path], path).toEqual(bytes);
    }
    expect(Object.keys(merged)).toHaveLength(Object.keys(original).length + 1);

    // Importing again changes nothing.
    expect((await importNotebookArchive(archive, partial)).importedPaths).toEqual([]);
    expect(await contentOf(partial)).toEqual(merged);
  });

  it('refuses to import into a location that holds a different notebook', async () => {
    const { fileSystem } = await createNotebook();
    const archive = await exportNotebookArchive(fileSystem);
    const other = new MemoryFileSystem();
    await createNotebookManifest(other);
    const before = await contentOf(other);
    expect(await rejectionOf(importNotebookArchive(archive, other))).toBeInstanceOf(
      InvalidArchiveError,
    );
    expect(await contentOf(other)).toEqual(before);
  });

  it('writes the manifest last', async () => {
    const { fileSystem } = await createNotebook();
    const archive = await exportNotebookArchive(fileSystem);
    const writes: string[] = [];
    const target = new MemoryFileSystem();
    const recording = new Proxy(target, {
      get(inner, property) {
        const member: unknown = Reflect.get(inner, property, inner);
        if (typeof member !== 'function') {
          return member;
        }
        return (...parameters: unknown[]): unknown => {
          if (property === 'append' || property === 'writeAtomic') {
            writes.push(parameters[0] as string);
          }
          return Reflect.apply(member, inner, parameters) as unknown;
        };
      },
    });
    await importNotebookArchive(archive, recording);
    expect(writes.at(-1)).toBe(MANIFEST_PATH);
    expect(writes.indexOf(MANIFEST_PATH)).toBe(writes.length - 1);
  });

  it('encodes a manifest the import accepts', async () => {
    const manifest = {
      format: 'inkleaf-notebook',
      formatVersion: 1,
      notebookId: NOTEBOOK_ID,
      createdAt: '2026-12-13T00:00:00.000Z',
      encryption: null,
    } as const;
    const archive = zipSync({ [MANIFEST_PATH]: encodeNotebookManifest(manifest) });
    const result = await importNotebookArchive(archive, new MemoryFileSystem());
    expect(result.manifest).toEqual(manifest);
  });
});
