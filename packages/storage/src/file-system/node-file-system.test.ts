import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeFileSystemContract } from './file-system-contract';
import { NodeFileSystem } from './node-file-system';
import { InvalidPathError, NotebookStorageError } from './notebook-file-system';

const createTemporaryDirectory = (): Promise<string> => mkdtemp(join(tmpdir(), 'inkleaf-storage-'));

describeFileSystemContract('NodeFileSystem', async () => {
  const directory = await createTemporaryDirectory();
  return {
    fileSystem: new NodeFileSystem(directory),
    dispose: () => rm(directory, { recursive: true, force: true }),
  };
});

describe('NodeFileSystem', () => {
  let directory: string;
  let rootDirectory: string;
  let fileSystem: NodeFileSystem;

  beforeEach(async () => {
    directory = await createTemporaryDirectory();
    rootDirectory = join(directory, 'notebook');
    fileSystem = new NodeFileSystem(rootDirectory);
    await fileSystem.ensureRoot();
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('stores files under the root with one directory per path segment', async () => {
    await fileSystem.append('pages/abc/one.ilog', Uint8Array.of(1, 2));
    expect(await readdir(join(rootDirectory, 'pages', 'abc'))).toEqual(['one.ilog']);
  });

  it('leaves no temporary file after an atomic write', async () => {
    await fileSystem.writeAtomic('assets/ab/blob', Uint8Array.of(1));
    await fileSystem.writeAtomic('assets/ab/blob', Uint8Array.of(2));
    expect(await readdir(join(rootDirectory, 'assets', 'ab'))).toEqual(['blob']);
  });

  it('removes directories that a remove left empty, but never the root', async () => {
    await fileSystem.append('pages/abc/one.ilog', Uint8Array.of(1));
    await fileSystem.remove('pages/abc/one.ilog');
    expect(await readdir(rootDirectory)).toEqual([]);
    expect(await fileSystem.list('')).toEqual([]);
  });

  it('survives appends racing with removes in the same directory', async () => {
    const operations: Promise<unknown>[] = [];
    for (let round = 0; round < 30; round += 1) {
      operations.push(fileSystem.append(`pages/abc/file-${round}`, Uint8Array.of(round)));
      operations.push(fileSystem.remove(`pages/abc/file-${round - 1}`));
    }
    await Promise.all(operations);
    expect(await fileSystem.read('pages/abc/file-29')).toEqual(Uint8Array.of(29));
  });

  it('rejects a path that leaves the root through a symbolic link', async () => {
    const outside = join(directory, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'secret'), 'secret');
    await symlink(outside, join(rootDirectory, 'link'));
    await symlink(join(outside, 'secret'), join(rootDirectory, 'file-link'));

    await expect(fileSystem.read('link/secret')).rejects.toBeInstanceOf(InvalidPathError);
    await expect(fileSystem.read('file-link')).rejects.toBeInstanceOf(InvalidPathError);
    await expect(fileSystem.append('link/new', Uint8Array.of(1))).rejects.toBeInstanceOf(
      InvalidPathError,
    );
    await expect(fileSystem.writeAtomic('link/new', Uint8Array.of(1))).rejects.toBeInstanceOf(
      InvalidPathError,
    );
    await expect(fileSystem.remove('link/secret')).rejects.toBeInstanceOf(InvalidPathError);
    expect(await readdir(outside)).toEqual(['secret']);
    // Links are not part of the notebook, so they are not listed either.
    expect(await fileSystem.list('')).toEqual([]);
  });

  it('allows a link that stays inside the root', async () => {
    await fileSystem.append('pages/abc/one.ilog', Uint8Array.of(1));
    await symlink(join(rootDirectory, 'pages'), join(rootDirectory, 'alias'));
    expect(await fileSystem.read('alias/abc/one.ilog')).toEqual(Uint8Array.of(1));
  });

  it('reports a root that has disappeared as not-found instead of recreating it', async () => {
    await fileSystem.append('index/a.ilog', Uint8Array.of(1));
    await rm(rootDirectory, { recursive: true });

    const outcomes = await Promise.allSettled([
      fileSystem.append('index/a.ilog', Uint8Array.of(2)),
      fileSystem.writeAtomic('inkleaf.json', Uint8Array.of(2)),
      fileSystem.list(''),
    ]);
    for (const outcome of outcomes) {
      expect(outcome.status).toBe('rejected');
      const rejection: unknown = outcome.status === 'rejected' ? outcome.reason : null;
      expect(rejection).toBeInstanceOf(NotebookStorageError);
      expect(rejection).toMatchObject({ reason: 'not-found' });
    }
    await expect(readdir(rootDirectory)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fileSystem.read('index/a.ilog')).toBeNull();
  });

  it('treats a directory at a file path as a missing file when reading', async () => {
    await fileSystem.append('pages/abc/one.ilog', Uint8Array.of(1));
    expect(await fileSystem.read('pages/abc')).toBeNull();
    expect(await fileSystem.read('pages/abc/one.ilog/deeper')).toBeNull();
  });
});
