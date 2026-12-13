import type { Zippable } from 'fflate';
import { unzipSync, zipSync } from 'fflate';
import { isAssetContent } from './asset-store';
import type { NotebookFileSystem } from './file-system/notebook-file-system';
import { assertValidPath, InvalidPathError } from './file-system/notebook-file-system';
import { classifyPath, MANIFEST_PATH } from './layout';
import type { NotebookManifest } from './notebook-manifest';
import { parseNotebookManifest, readNotebookManifest } from './notebook-manifest';

/** The earliest moment a zip entry can be dated. */
const ZIP_EPOCH_MS = Date.UTC(1980, 0, 1);
const SEGMENT_COMPRESSION_LEVEL = 6;
/** Images and PDFs are already compressed; deflating them again only costs time. */
const ASSET_COMPRESSION_LEVEL = 0;

/** The bytes are not an archive this function can restore a notebook from. */
export class InvalidArchiveError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'InvalidArchiveError';
  }
}

export interface ImportedNotebook {
  readonly manifest: NotebookManifest;
  /** Files written or extended, manifest included. */
  readonly importedPaths: string[];
  /**
   * Archive entries left out: files that are not part of the notebook format, and assets whose
   * bytes do not match their name.
   */
  readonly skippedPaths: string[];
}

/**
 * Packs a notebook into one zip file: its manifest, every segment and every asset, under the
 * same paths as in the folder. Files that are not part of the format are left out. The result
 * depends only on the notebook's content, so exporting twice gives identical bytes.
 * @throws InvalidArchiveError when the file system holds no notebook
 * @throws UnsupportedNotebookError when its manifest must be refused
 */
export async function exportNotebookArchive(fileSystem: NotebookFileSystem): Promise<Uint8Array> {
  const manifest = await readNotebookManifest(fileSystem);
  if (manifest === null) {
    throw new InvalidArchiveError('There is no notebook here to export');
  }
  const createdAtMs = Date.parse(manifest.createdAt);
  // Dated by the notebook, not by the clock, so that the archive is reproducible.
  const modifiedAtMs = Number.isFinite(createdAtMs)
    ? Math.max(createdAtMs, ZIP_EPOCH_MS)
    : ZIP_EPOCH_MS;

  const entries = (await fileSystem.list(''))
    .filter((entry) => classifyPath(entry.path).kind !== 'unknown')
    .sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
  const files: Zippable = {};
  for (const entry of entries) {
    const bytes = await fileSystem.read(entry.path);
    if (bytes === null) {
      continue;
    }
    const isAsset = classifyPath(entry.path).kind === 'asset';
    const level = isAsset ? ASSET_COMPRESSION_LEVEL : SEGMENT_COMPRESSION_LEVEL;
    files[entry.path] = [bytes, { level, mtime: modifiedAtMs }];
  }
  return zipSync(files);
}

/**
 * Restores a notebook from an archive made by {@link exportNotebookArchive} into `fileSystem`.
 *
 * The target must be empty or hold (part of) the same notebook; in the second case the archive
 * is merged in, which the format makes safe: segments are extended, never rewritten, and assets
 * are added. Every entry's path is validated before anything is written, and an archive with a
 * path that would leave the notebook is rejected whole. The manifest is written last, so an
 * interrupted import never looks like a finished one.
 * @throws InvalidArchiveError
 * @throws UnsupportedNotebookError when the archived manifest must be refused
 */
export async function importNotebookArchive(
  archive: Uint8Array,
  fileSystem: NotebookFileSystem,
): Promise<ImportedNotebook> {
  const skippedPaths: string[] = [];
  const invalidPaths: string[] = [];
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(archive, {
      // Decided from the name alone, so nothing that will not be used is ever inflated.
      filter: (file) => {
        if (file.name.endsWith('/')) {
          return false;
        }
        if (!isValidPath(file.name)) {
          invalidPaths.push(file.name);
          return false;
        }
        if (classifyPath(file.name).kind === 'unknown') {
          skippedPaths.push(file.name);
          return false;
        }
        return true;
      },
    });
  } catch (error) {
    throw new InvalidArchiveError('The file is not a readable zip archive', { cause: error });
  }
  if (invalidPaths.length > 0) {
    throw new InvalidArchiveError(
      `The archive contains a path outside the notebook: ${JSON.stringify(invalidPaths[0])}`,
    );
  }
  const manifestBytes = files[MANIFEST_PATH];
  if (manifestBytes === undefined) {
    throw new InvalidArchiveError('The archive does not contain a notebook (no inkleaf.json)');
  }
  const manifest = parseNotebookManifest(manifestBytes);
  const existingManifest = await readNotebookManifest(fileSystem);
  if (existingManifest !== null && existingManifest.notebookId !== manifest.notebookId) {
    throw new InvalidArchiveError('The target already holds a different notebook');
  }

  const existingSizes = new Map(
    (await fileSystem.list('')).map((entry) => [entry.path, entry.size]),
  );
  const importedPaths: string[] = [];
  for (const [path, bytes] of Object.entries(files)) {
    const classified = classifyPath(path);
    if (classified.kind === 'segment') {
      // By the format's rules the target holds a prefix of the same bytes: send it the tail.
      const existingSize = existingSizes.get(path) ?? 0;
      if (bytes.length > existingSize) {
        await fileSystem.append(path, bytes.subarray(existingSize), { expectedSize: existingSize });
        importedPaths.push(path);
      }
    } else if (classified.kind === 'asset') {
      if (!(await isAssetContent(classified.hash, bytes))) {
        skippedPaths.push(path);
      } else if (existingSizes.get(path) !== bytes.length) {
        await fileSystem.writeAtomic(path, bytes);
        importedPaths.push(path);
      }
    }
  }
  if (existingManifest === null) {
    await fileSystem.writeAtomic(MANIFEST_PATH, manifestBytes);
    importedPaths.push(MANIFEST_PATH);
  }
  return { manifest, importedPaths, skippedPaths };
}

function isValidPath(path: string): boolean {
  try {
    assertValidPath(path);
    return true;
  } catch (error) {
    if (error instanceof InvalidPathError) {
      return false;
    }
    throw error;
  }
}
