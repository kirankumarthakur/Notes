import type { AssetHash, PageId, ReplicaId } from '@inkleaf/core';

/**
 * Where things live inside a notebook folder. The single source of truth for path conventions;
 * see docs/architecture/02-storage-format.md §2.
 */

export const MANIFEST_PATH = 'inkleaf.json';
export const INDEX_DIRECTORY = 'index';
export const PAGES_DIRECTORY = 'pages';
export const ASSETS_DIRECTORY = 'assets';

/** A segment written incrementally by one session. */
export const LOG_SEGMENT_EXTENSION = '.ilog';
/** A compaction result that supersedes older segments. */
export const SNAPSHOT_SEGMENT_EXTENSION = '.isnap';

export type SegmentKind = 'log' | 'snapshot';

const SEGMENT_NUMBER_DIGITS = 6;
export const SEGMENT_NONCE_LENGTH = 8;
const ID = '[0-9a-hjkmnp-tv-z]{16}';
const NONCE = `[0-9a-hjkmnp-tv-z]{${SEGMENT_NONCE_LENGTH}}`;
const SEGMENT_FILE_NAME = new RegExp(`^(${ID})-(\\d{6,})-(${NONCE})\\.(ilog|isnap)$`);
const PAGE_FILE_PATH = new RegExp(`^${PAGES_DIRECTORY}/(${ID})/`);
const PAGE_DIRECTORY = new RegExp(`^${PAGES_DIRECTORY}/${ID}$`);
const ASSET_FILE_PATH = new RegExp(`^${ASSETS_DIRECTORY}/([0-9a-f]{2})/([0-9a-f]{64})$`);

export function pageDirectory(pageId: PageId): string {
  return `${PAGES_DIRECTORY}/${pageId}`;
}

/** True for a directory that holds a document's segments: `index` or `pages/<pageId>`. */
export function isDocumentDirectory(directory: string): boolean {
  return directory === INDEX_DIRECTORY || PAGE_DIRECTORY.test(directory);
}

export interface SegmentFileName {
  readonly replicaId: ReplicaId;
  /** Orders one replica's segments of a document; not unique on its own. */
  readonly segmentNumber: number;
  /** Random per file: what makes the path impossible to create twice. */
  readonly nonce: string;
  readonly kind: SegmentKind;
}

export function formatSegmentFileName(name: SegmentFileName): string {
  const number = String(name.segmentNumber).padStart(SEGMENT_NUMBER_DIGITS, '0');
  const extension = name.kind === 'log' ? LOG_SEGMENT_EXTENSION : SNAPSHOT_SEGMENT_EXTENSION;
  return `${name.replicaId}-${number}-${name.nonce}${extension}`;
}

/** Parses a segment file name; `null` for anything else. */
export function parseSegmentFileName(fileName: string): SegmentFileName | null {
  const match = SEGMENT_FILE_NAME.exec(fileName);
  if (match === null) {
    return null;
  }
  return {
    replicaId: match[1] as ReplicaId,
    segmentNumber: Number(match[2]),
    nonce: match[3] as string,
    kind: match[4] === 'ilog' ? 'log' : 'snapshot',
  };
}

export function assetPath(hash: AssetHash): string {
  return `${ASSETS_DIRECTORY}/${hash.slice(0, 2)}/${hash}`;
}

/** What a path inside a notebook is, as far as storage and sync care. */
export type NotebookPathKind =
  | { readonly kind: 'manifest' }
  | { readonly kind: 'segment'; readonly directory: string; readonly name: SegmentFileName }
  | { readonly kind: 'asset'; readonly hash: AssetHash }
  /** Not part of the format: left alone and never transferred. */
  | { readonly kind: 'unknown' };

export function classifyPath(path: string): NotebookPathKind {
  if (path === MANIFEST_PATH) {
    return { kind: 'manifest' };
  }
  const assetMatch = ASSET_FILE_PATH.exec(path);
  if (assetMatch !== null && (assetMatch[2] as string).startsWith(assetMatch[1] as string)) {
    return { kind: 'asset', hash: assetMatch[2] as AssetHash };
  }
  const directory = directoryOfPath(path);
  const name = parseSegmentFileName(fileNameOfPath(path));
  if (isDocumentDirectory(directory) && name !== null) {
    return { kind: 'segment', directory, name };
  }
  return { kind: 'unknown' };
}

/** The page a path belongs to, or `null` if it is not under `pages/<pageId>/`. */
export function pageIdOfPath(path: string): PageId | null {
  const match = PAGE_FILE_PATH.exec(path);
  return match === null ? null : (match[1] as PageId);
}

export function fileNameOfPath(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function directoryOfPath(path: string): string {
  const separatorIndex = path.lastIndexOf('/');
  return separatorIndex === -1 ? '' : path.slice(0, separatorIndex);
}
