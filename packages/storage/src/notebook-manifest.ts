import type { NotebookId } from '@inkleaf/core';
import { createNotebookId, isIdString } from '@inkleaf/core';
import type { NotebookFileSystem } from './file-system/notebook-file-system';
import { MANIFEST_PATH } from './layout';

export const NOTEBOOK_FORMAT = 'inkleaf-notebook';
/** The directory layout this code reads and writes (format specification §2). */
export const NOTEBOOK_FORMAT_VERSION = 1;

/** The content of `inkleaf.json`: written once when a notebook is created, never modified. */
export interface NotebookManifest {
  readonly format: typeof NOTEBOOK_FORMAT;
  readonly formatVersion: typeof NOTEBOOK_FORMAT_VERSION;
  readonly notebookId: NotebookId;
  /** ISO 8601 timestamp. */
  readonly createdAt: string;
  /** Reserved; always `null` in format version 1. */
  readonly encryption: null;
}

/**
 * Why a manifest cannot be used.
 *
 * - `malformed`: not a notebook manifest at all.
 * - `format-version`: a layout this version of Inkleaf does not know; the user must update.
 * - `encryption`: the notebook is encrypted, which this version does not support.
 */
export type UnsupportedNotebookReason = 'malformed' | 'format-version' | 'encryption';

/** A folder's `inkleaf.json` exists but this reader must refuse the notebook. */
export class UnsupportedNotebookError extends Error {
  constructor(
    readonly reason: UnsupportedNotebookReason,
    message: string,
  ) {
    super(message);
    this.name = 'UnsupportedNotebookError';
  }
}

/** A notebook was about to be created where one already exists. */
export class NotebookExistsError extends Error {
  constructor(readonly notebookId: NotebookId) {
    super(`This location already holds the notebook ${notebookId}`);
    this.name = 'NotebookExistsError';
  }
}

export function encodeNotebookManifest(manifest: NotebookManifest): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(manifest, null, 2)}\n`);
}

/**
 * Validates the bytes of an `inkleaf.json`. Keys this version does not know are ignored.
 * @throws UnsupportedNotebookError
 */
export function parseNotebookManifest(bytes: Uint8Array): NotebookManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new UnsupportedNotebookError('malformed', 'inkleaf.json is not valid JSON');
  }
  if (typeof parsed !== 'object' || parsed === null) {
    throw new UnsupportedNotebookError('malformed', 'inkleaf.json is not an object');
  }
  const fields = parsed as Record<string, unknown>;
  if (fields['format'] !== NOTEBOOK_FORMAT) {
    throw new UnsupportedNotebookError('malformed', 'inkleaf.json does not describe a notebook');
  }
  if (fields['formatVersion'] !== NOTEBOOK_FORMAT_VERSION) {
    throw new UnsupportedNotebookError(
      'format-version',
      `Notebook format version ${String(fields['formatVersion'])} is not supported`,
    );
  }
  if (fields['encryption'] !== null) {
    throw new UnsupportedNotebookError('encryption', 'Encrypted notebooks are not supported');
  }
  const { notebookId, createdAt } = fields;
  if (!isIdString(notebookId) || typeof createdAt !== 'string') {
    throw new UnsupportedNotebookError(
      'malformed',
      'inkleaf.json has no valid notebook id or date',
    );
  }
  return {
    format: NOTEBOOK_FORMAT,
    formatVersion: NOTEBOOK_FORMAT_VERSION,
    notebookId: notebookId as NotebookId,
    createdAt,
    encryption: null,
  };
}

/**
 * The manifest of the notebook in `fileSystem`, or `null` when there is none (an empty location,
 * or a notebook whose manifest has not synced yet).
 * @throws UnsupportedNotebookError when there is one this reader must refuse
 */
export async function readNotebookManifest(
  fileSystem: NotebookFileSystem,
): Promise<NotebookManifest | null> {
  const bytes = await fileSystem.read(MANIFEST_PATH);
  return bytes === null ? null : parseNotebookManifest(bytes);
}

export interface CreateNotebookManifestOptions {
  /** Defaults to a new random id. */
  readonly notebookId?: NotebookId;
  /** Epoch milliseconds; defaults to `Date.now`. */
  readonly now?: () => number;
}

/**
 * Creates a notebook by writing its manifest, atomically.
 * @throws NotebookExistsError when the location already holds a notebook
 * @throws UnsupportedNotebookError when it holds a manifest this reader must refuse
 */
export async function createNotebookManifest(
  fileSystem: NotebookFileSystem,
  options: CreateNotebookManifestOptions = {},
): Promise<NotebookManifest> {
  const existing = await readNotebookManifest(fileSystem);
  if (existing !== null) {
    throw new NotebookExistsError(existing.notebookId);
  }
  const manifest: NotebookManifest = {
    format: NOTEBOOK_FORMAT,
    formatVersion: NOTEBOOK_FORMAT_VERSION,
    notebookId: options.notebookId ?? createNotebookId(),
    createdAt: new Date((options.now ?? Date.now)()).toISOString(),
    encryption: null,
  };
  await fileSystem.writeAtomic(MANIFEST_PATH, encodeNotebookManifest(manifest));
  return manifest;
}
