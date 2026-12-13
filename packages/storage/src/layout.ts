import type { AssetHash, PageId, ReplicaId } from '@inkleaf/core';

/**
 * Where things live inside a notebook folder. The single source of truth for path conventions;
 * see docs/architecture/02-storage-format.md §2.
 */

export const MANIFEST_PATH = 'inkleaf.json';
export const INDEX_DIRECTORY = 'index';
export const PAGES_DIRECTORY = 'pages';
export const ASSETS_DIRECTORY = 'assets';
export const SEGMENT_EXTENSION = '.ilog';
export const DELETION_MARKER_EXTENSION = '.gone';

const SEGMENT_NUMBER_DIGITS = 6;
const SEGMENT_FILE_NAME = /^([0-9a-hjkmnp-tv-z]{16})-(\d{6,})\.ilog$/;
const DELETION_MARKER_FILE_NAME = /^([0-9a-hjkmnp-tv-z]{16})\.gone$/;

export function pageDirectory(pageId: PageId): string {
  return `${PAGES_DIRECTORY}/${pageId}`;
}

export function segmentFileName(replicaId: ReplicaId, segmentNumber: number): string {
  return `${replicaId}-${String(segmentNumber).padStart(SEGMENT_NUMBER_DIGITS, '0')}${SEGMENT_EXTENSION}`;
}

export function deletionMarkerFileName(replicaId: ReplicaId): string {
  return `${replicaId}${DELETION_MARKER_EXTENSION}`;
}

export interface SegmentFileName {
  readonly replicaId: ReplicaId;
  readonly segmentNumber: number;
}

/** Parses `<replicaId>-<number>.ilog`; `null` for anything else. */
export function parseSegmentFileName(fileName: string): SegmentFileName | null {
  const match = SEGMENT_FILE_NAME.exec(fileName);
  if (match === null) {
    return null;
  }
  return { replicaId: match[1] as ReplicaId, segmentNumber: Number(match[2]) };
}

/** Parses `<replicaId>.gone`; `null` for anything else. */
export function parseDeletionMarkerFileName(fileName: string): ReplicaId | null {
  const match = DELETION_MARKER_FILE_NAME.exec(fileName);
  return match === null ? null : (match[1] as ReplicaId);
}

export function assetPath(hash: AssetHash): string {
  return `${ASSETS_DIRECTORY}/${hash.slice(0, 2)}/${hash}`;
}

/**
 * The replica allowed to write a path, or `null` for paths nobody owns (the manifest and
 * assets, which are written once and never modified).
 */
export function ownerOfPath(path: string): ReplicaId | null {
  const fileName = path.slice(path.lastIndexOf('/') + 1);
  return parseSegmentFileName(fileName)?.replicaId ?? parseDeletionMarkerFileName(fileName);
}

export function fileNameOfPath(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1);
}

export function directoryOfPath(path: string): string {
  const separatorIndex = path.lastIndexOf('/');
  return separatorIndex === -1 ? '' : path.slice(0, separatorIndex);
}
