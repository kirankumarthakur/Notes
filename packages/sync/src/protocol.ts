import type { ByteRange, FileEntry } from '@inkleaf/storage';

/*
 * The wire protocol between `HttpRemoteStore` and `apps/sync-server` (low-level design §3.1).
 *
 *   PUT    /v1/notebooks/:notebookId                        create (idempotent)
 *   GET    /v1/notebooks/:notebookId/files                  → FileListBody
 *   GET    /v1/notebooks/:notebookId/files/<path>           bytes; honours `Range: bytes=a-b`
 *   POST   /v1/notebooks/:notebookId/files/<path>?offset=N  append at N → SizeBody; 409 SizeBody
 *   PUT    /v1/notebooks/:notebookId/files/<path>           whole-file write
 *   DELETE /v1/notebooks/:notebookId/files/<path>
 *
 * Every request carries `Authorization: Bearer <token>`. Errors carry an `ErrorBody`.
 */

export const NOTEBOOKS_ROUTE = '/v1/notebooks';
/** The path segment between a notebook id and a file path. */
export const FILES_ROUTE_SEGMENT = 'files';
/** Query parameter of an append: the offset the bytes apply at. */
export const OFFSET_PARAMETER = 'offset';
export const BINARY_CONTENT_TYPE = 'application/octet-stream';
export const JSON_CONTENT_TYPE = 'application/json';

/** Body of a file listing. */
export type FileListBody = readonly FileEntry[];

/** Body of a successful append (the size afterwards) and of a 409 (the actual size). */
export interface SizeBody {
  readonly size: number;
}

/** Body of every other non-2xx response. */
export interface ErrorBody {
  readonly error: string;
}

/** URL path of a notebook. */
export function notebookRoute(notebookId: string): string {
  return `${NOTEBOOKS_ROUTE}/${encodeURIComponent(notebookId)}`;
}

/** URL path of a notebook's file listing. */
export function fileListRoute(notebookId: string): string {
  return `${notebookRoute(notebookId)}/${FILES_ROUTE_SEGMENT}`;
}

/** URL path of one file. Each segment of `path` is percent-encoded; the `/` between them is kept. */
export function fileRoute(notebookId: string, path: string): string {
  return `${fileListRoute(notebookId)}/${path.split('/').map(encodeURIComponent).join('/')}`;
}

/** What a request path addresses. */
export type ParsedRoute =
  | { readonly kind: 'notebook'; readonly notebookId: string }
  | { readonly kind: 'file-list'; readonly notebookId: string }
  | { readonly kind: 'file'; readonly notebookId: string; readonly path: string };

/**
 * Parses the path part of a request URL (no query string). `null` for anything that is not one
 * of the routes, including a path whose percent-encoding is malformed. The notebook id and file
 * path are returned decoded and not otherwise validated.
 */
export function parseRoute(urlPath: string): ParsedRoute | null {
  if (!urlPath.startsWith(`${NOTEBOOKS_ROUTE}/`)) {
    return null;
  }
  let segments: string[];
  try {
    segments = urlPath
      .slice(NOTEBOOKS_ROUTE.length + 1)
      .split('/')
      .map(decodeURIComponent);
  } catch {
    return null;
  }
  const [notebookId, filesSegment, ...pathSegments] = segments;
  if (notebookId === undefined || notebookId === '') {
    return null;
  }
  if (filesSegment === undefined) {
    return { kind: 'notebook', notebookId };
  }
  if (filesSegment !== FILES_ROUTE_SEGMENT) {
    return null;
  }
  if (pathSegments.length === 0) {
    return { kind: 'file-list', notebookId };
  }
  // A decoded segment containing `/` would change which file the path names.
  if (pathSegments.some((segment) => segment.includes('/'))) {
    return null;
  }
  return { kind: 'file', notebookId, path: pathSegments.join('/') };
}

/**
 * The `Range` header value that selects `range`, or `null` when the whole file is wanted. A
 * zero-length range cannot be expressed in HTTP; callers handle it without a ranged request.
 * @throws RangeError for a zero-length range
 */
export function formatRangeHeader(range: ByteRange | undefined): string | null {
  const offset = range?.offset ?? 0;
  const length = range?.length;
  if (length === 0) {
    throw new RangeError('A zero-length range cannot be sent as a Range header');
  }
  if (length === undefined) {
    return offset === 0 ? null : `bytes=${offset}-`;
  }
  return `bytes=${offset}-${offset + length - 1}`;
}

/**
 * Parses a `Range` header of the two forms the client sends, `bytes=a-` and `bytes=a-b`. `null`
 * for anything else (suffix ranges, several ranges, other units), which a server may answer with
 * the whole file.
 */
export function parseRangeHeader(header: string): ByteRange | null {
  const match = /^bytes=(\d+)-(\d*)$/.exec(header.trim());
  if (match === null) {
    return null;
  }
  const offset = Number(match[1]);
  if (!Number.isSafeInteger(offset)) {
    return null;
  }
  if (match[2] === '') {
    return { offset };
  }
  const last = Number(match[2]);
  if (!Number.isSafeInteger(last) || last < offset) {
    return null;
  }
  return { offset, length: last - offset + 1 };
}

/** Validates a decoded listing body; `null` when it is not one. */
export function parseFileListBody(body: unknown): FileEntry[] | null {
  if (!Array.isArray(body)) {
    return null;
  }
  const entries: FileEntry[] = [];
  for (const item of body as unknown[]) {
    if (typeof item !== 'object' || item === null) {
      return null;
    }
    const { path, size } = item as { path?: unknown; size?: unknown };
    if (typeof path !== 'string' || !isSize(size)) {
      return null;
    }
    entries.push({ path, size });
  }
  return entries;
}

/** Validates a decoded {@link SizeBody} and returns its size; `null` when it is not one. */
export function parseSizeBody(body: unknown): number | null {
  if (typeof body !== 'object' || body === null) {
    return null;
  }
  const { size } = body as { size?: unknown };
  return isSize(size) ? size : null;
}

/** The message of a decoded {@link ErrorBody}; `null` when it is not one. */
export function parseErrorBody(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) {
    return null;
  }
  const { error } = body as { error?: unknown };
  return typeof error === 'string' ? error : null;
}

function isSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
