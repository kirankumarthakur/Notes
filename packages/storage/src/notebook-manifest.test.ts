import { parseNotebookId } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import { MemoryFileSystem } from './file-system/memory-file-system';
import { MANIFEST_PATH } from './layout';
import {
  createNotebookManifest,
  encodeNotebookManifest,
  NotebookExistsError,
  parseNotebookManifest,
  readNotebookManifest,
  UnsupportedNotebookError,
} from './notebook-manifest';

const NOTEBOOK_ID = parseNotebookId('0123456789abcdef');
const json = (value: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(value));

const VALID = {
  format: 'inkleaf-notebook',
  formatVersion: 1,
  notebookId: NOTEBOOK_ID,
  createdAt: '2026-12-13T10:00:00.000Z',
  encryption: null,
};

describe('notebook manifest', () => {
  it('reads null where there is no notebook', async () => {
    expect(await readNotebookManifest(new MemoryFileSystem())).toBeNull();
  });

  it('creates inkleaf.json exactly as the format specifies and reads it back', async () => {
    const fileSystem = new MemoryFileSystem();
    const manifest = await createNotebookManifest(fileSystem, {
      notebookId: NOTEBOOK_ID,
      now: () => Date.UTC(2026, 11, 13, 10, 0, 0),
    });
    expect(manifest).toEqual(VALID);
    const stored = new TextDecoder().decode((await fileSystem.read(MANIFEST_PATH)) ?? undefined);
    expect(JSON.parse(stored)).toEqual(VALID);
    expect(await readNotebookManifest(fileSystem)).toEqual(VALID);
  });

  it('generates a notebook id and timestamp by default', async () => {
    const first = await createNotebookManifest(new MemoryFileSystem());
    const second = await createNotebookManifest(new MemoryFileSystem());
    expect(first.notebookId).toMatch(/^[0-9a-hjkmnp-tv-z]{16}$/);
    expect(first.notebookId).not.toBe(second.notebookId);
    expect(Number.isNaN(Date.parse(first.createdAt))).toBe(false);
  });

  it('never overwrites an existing manifest', async () => {
    const fileSystem = new MemoryFileSystem();
    const original = await createNotebookManifest(fileSystem);
    const rejection = await createNotebookManifest(fileSystem).catch((error: unknown) => error);
    expect(rejection).toBeInstanceOf(NotebookExistsError);
    expect(rejection).toMatchObject({ notebookId: original.notebookId });
    expect(await readNotebookManifest(fileSystem)).toEqual(original);
  });

  it('round-trips through its encoding and ignores keys it does not know', () => {
    expect(parseNotebookManifest(encodeNotebookManifest(VALID as never))).toEqual(VALID);
    expect(parseNotebookManifest(json({ ...VALID, futureKey: { anything: true } }))).toEqual(VALID);
  });

  it.each([
    ['a newer format version', { ...VALID, formatVersion: 2 }, 'format-version'],
    ['a missing format version', { ...VALID, formatVersion: undefined }, 'format-version'],
    ['encryption', { ...VALID, encryption: { scheme: 'age' } }, 'encryption'],
    ['an absent encryption key', { ...VALID, encryption: undefined }, 'encryption'],
    ['another format', { ...VALID, format: 'something-else' }, 'malformed'],
    ['a malformed notebook id', { ...VALID, notebookId: 'NOT-AN-ID' }, 'malformed'],
    ['a missing date', { ...VALID, createdAt: 5 }, 'malformed'],
    ['a JSON array', [VALID], 'malformed'],
    ['JSON null', null, 'malformed'],
  ])('refuses %s', async (_name, content, reason) => {
    const fileSystem = new MemoryFileSystem();
    await fileSystem.writeAtomic(MANIFEST_PATH, json(content));
    const rejection = await readNotebookManifest(fileSystem).catch((error: unknown) => error);
    expect(rejection).toBeInstanceOf(UnsupportedNotebookError);
    expect(rejection).toMatchObject({ reason });
    // Creating a notebook over something unreadable must not destroy it.
    await expect(createNotebookManifest(fileSystem)).rejects.toBeInstanceOf(
      UnsupportedNotebookError,
    );
  });

  it('refuses bytes that are not JSON or not UTF-8', () => {
    expect(() => parseNotebookManifest(new TextEncoder().encode('{not json'))).toThrow(
      UnsupportedNotebookError,
    );
    expect(() => parseNotebookManifest(Uint8Array.of(0xff, 0xfe, 0x00))).toThrow(
      UnsupportedNotebookError,
    );
    expect(() => parseNotebookManifest(new Uint8Array(0))).toThrow(UnsupportedNotebookError);
  });
});
