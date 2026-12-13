import type { IncomingMessage, Server, ServerResponse } from 'node:http';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ByteRange } from '@inkleaf/storage';
import {
  BINARY_CONTENT_TYPE,
  JSON_CONTENT_TYPE,
  OFFSET_PARAMETER,
  OffsetMismatchError,
  parseRangeHeader,
  parseRoute,
  RemoteNotebookMissingError,
  RemoteRejectedError,
  RemoteUnavailableError,
} from '@inkleaf/sync';
import type { ErrorBody, ParsedRoute, SizeBody } from '@inkleaf/sync';
import { isAuthorized } from './bearer-token';
import { corsHeaders } from './cors';
import type { ServedNotebook } from './notebook-stores';
import { NotebookStores } from './notebook-stores';
import { PayloadTooLargeError, readRequestBody, RequestAbortedError } from './request-body';

const DEFAULT_MAX_APPEND_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_WHOLE_FILE_BYTES = 64 * 1024 * 1024;
/** A file is sent in slices of this size, so that serving a large asset does not hold it whole. */
const RESPONSE_SLICE_BYTES = 1024 * 1024;

export interface SyncServerOptions {
  /** Where notebooks are kept, one sub-directory per notebook id. Created when first needed. */
  readonly dataDirectory: string;
  /** The bearer token every request must present. */
  readonly token: string;
  /**
   * The web origin allowed to call the API from a browser (e.g. `https://notes.example.org`),
   * `*` for any, or `null` to send no CORS headers at all. Default `null`.
   */
  readonly allowedOrigin?: string | null;
  /** Largest body of one append. Default 8 MiB; the client sends 1 MiB chunks. */
  readonly maxAppendBytes?: number;
  /** Largest asset or manifest. Default 64 MiB. */
  readonly maxWholeFileBytes?: number;
}

export interface ListenOptions {
  /** Default 0: any free port. */
  readonly port?: number;
  /** Default `127.0.0.1`. */
  readonly host?: string;
}

export interface SyncServer {
  /** Starts accepting connections and resolves with the address actually bound. */
  listen(options?: ListenOptions): Promise<{ readonly host: string; readonly port: number }>;
  /** Stops accepting connections, drops idle ones and resolves when in-flight requests end. */
  close(): Promise<void>;
}

/** A failure that maps directly to an HTTP status. */
class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly headers: Readonly<Record<string, string>> = {},
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

/**
 * Creates the reference sync server (low-level design §3.1): the notebook file API over a
 * directory, with nothing interpreted. It cannot see notebook names or contents beyond bytes.
 *
 * What it guarantees to every client, whatever another client does: a request without the right
 * token changes and reveals nothing; appends to one file apply one at a time, each only at the
 * offset it states; no request shortens or overwrites a segment; an asset is published only if
 * its bytes match its name; a request body cut short is not applied at all.
 * @throws RangeError when the token is empty or a size limit is not a positive integer
 */
export function createSyncServer(options: SyncServerOptions): SyncServer {
  if (options.token === '') {
    throw new RangeError('The sync server needs a non-empty access token');
  }
  const maxAppendBytes = positiveInteger(
    options.maxAppendBytes ?? DEFAULT_MAX_APPEND_BYTES,
    'maxAppendBytes',
  );
  const maxWholeFileBytes = positiveInteger(
    options.maxWholeFileBytes ?? DEFAULT_MAX_WHOLE_FILE_BYTES,
    'maxWholeFileBytes',
  );
  const allowedOrigin = options.allowedOrigin ?? null;
  const notebooks = new NotebookStores(options.dataDirectory);

  /** Carries out an authorised request and writes the response. */
  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const [rawPath = '', rawQuery = ''] = splitOnce(request.url ?? '', '?');
    const route = parseRoute(rawPath);
    if (route === null) {
      throw new HttpError(404, 'No such route');
    }
    const notebook = notebooks.get(route.notebookId);
    if (notebook === null) {
      throw new HttpError(400, 'Not a valid notebook id');
    }
    const method = request.method ?? 'GET';
    switch (route.kind) {
      case 'notebook':
        assertMethod(method, ['PUT']);
        await notebook.store.ensureNotebook();
        sendEmpty(response, 204);
        return;
      case 'file-list':
        assertMethod(method, ['GET']);
        sendJson(response, 200, await notebook.store.list());
        return;
      case 'file':
        await handleFile(request, response, method, route, notebook, rawQuery);
        return;
    }
  };

  const handleFile = async (
    request: IncomingMessage,
    response: ServerResponse,
    method: string,
    route: Extract<ParsedRoute, { kind: 'file' }>,
    notebook: ServedNotebook,
    rawQuery: string,
  ): Promise<void> => {
    assertMethod(method, ['GET', 'POST', 'PUT', 'DELETE']);
    switch (method) {
      case 'GET':
        await sendFile(request, response, notebook, route.path);
        return;
      case 'POST': {
        const offset = parseOffset(new URLSearchParams(rawQuery).get(OFFSET_PARAMETER));
        const body = await readRequestBody(request, maxAppendBytes);
        const size = await notebook.store.append(route.path, offset, body);
        sendJson(response, 200, { size } satisfies SizeBody);
        return;
      }
      case 'PUT': {
        const body = await readRequestBody(request, maxWholeFileBytes);
        await notebook.store.writeWhole(route.path, body);
        sendEmpty(response, 204);
        return;
      }
      case 'DELETE':
        await notebook.store.remove(route.path);
        sendEmpty(response, 204);
        return;
    }
  };

  const server: Server = createServer((request, response) => {
    for (const [name, value] of Object.entries(
      corsHeaders(request.headers.origin, allowedOrigin),
    )) {
      response.setHeader(name, value);
    }
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    if (request.method === 'OPTIONS') {
      // A preflight carries no credentials by design; it reveals only the CORS policy.
      sendEmpty(response, 204);
      return;
    }
    if (!isAuthorized(request.headers.authorization, options.token)) {
      sendError(
        request,
        response,
        new HttpError(401, 'Missing or wrong access token', {
          'WWW-Authenticate': 'Bearer',
        }),
      );
      return;
    }
    handle(request, response).catch((error: unknown) => {
      sendError(request, response, error);
    });
  });

  return {
    listen: (listenOptions = {}) =>
      new Promise((resolve, reject) => {
        const host = listenOptions.host ?? '127.0.0.1';
        server.once('error', reject);
        server.listen(listenOptions.port ?? 0, host, () => {
          server.off('error', reject);
          resolve({ host, port: (server.address() as AddressInfo).port });
        });
      }),
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => {
          if (error === undefined) {
            resolve();
          } else {
            reject(error);
          }
        });
        server.closeIdleConnections();
      }),
  };
}

/** Sends a file, or the part of it a `Range` header selects, slice by slice. */
async function sendFile(
  request: IncomingMessage,
  response: ServerResponse,
  notebook: ServedNotebook,
  path: string,
): Promise<void> {
  // Validates the path and tells a missing file (404) from an empty one.
  const firstByte = await notebook.store.read(path, { offset: 0, length: 1 });
  if (firstByte === null) {
    throw new HttpError(404, 'No such file');
  }
  const entries = await notebook.fileSystem.list(path);
  const size = entries.find((entry) => entry.path === path)?.size ?? 0;
  const rangeHeader = request.headers.range;
  const range: ByteRange | null = rangeHeader === undefined ? null : parseRangeHeader(rangeHeader);
  const start = range?.offset ?? 0;
  if (range !== null && start >= size) {
    throw new HttpError(416, 'The range starts at or past the end of the file', {
      'Content-Range': `bytes */${size}`,
    });
  }
  const end = range?.length === undefined ? size : Math.min(size, start + range.length);
  response.statusCode = range === null ? 200 : 206;
  response.setHeader('Content-Type', BINARY_CONTENT_TYPE);
  response.setHeader('Accept-Ranges', 'bytes');
  response.setHeader('Content-Length', String(end - start));
  if (range !== null) {
    response.setHeader('Content-Range', `bytes ${start}-${end - 1}/${size}`);
  }
  for (let offset = start; offset < end;) {
    const length = Math.min(RESPONSE_SLICE_BYTES, end - offset);
    const slice = await notebook.store.read(path, { offset, length });
    if (slice === null || slice.length !== length) {
      // Removed underneath the response. The declared length cannot be honoured any more, and a
      // dropped connection is the only way to say so.
      response.destroy();
      return;
    }
    if (!response.write(slice)) {
      await waitForDrain(response);
    }
    offset += length;
  }
  response.end();
}

/** Resolves when the response can take more data, or the client has gone. */
function waitForDrain(response: ServerResponse): Promise<void> {
  return new Promise((resolve) => {
    const settle = (): void => {
      response.off('drain', settle);
      response.off('close', settle);
      resolve();
    };
    response.once('drain', settle);
    response.once('close', settle);
  });
}

function sendError(request: IncomingMessage, response: ServerResponse, error: unknown): void {
  if (response.headersSent) {
    // Too late for a status line: the body was already being sent.
    response.destroy();
    return;
  }
  if (error instanceof RequestAbortedError) {
    response.destroy();
    return;
  }
  if (error instanceof OffsetMismatchError) {
    sendJson(response, 409, { size: error.actualSize } satisfies SizeBody);
    return;
  }
  const failure = toHttpError(error);
  for (const [name, value] of Object.entries(failure.headers)) {
    response.setHeader(name, value);
  }
  if (hasUnreadBody(request)) {
    // Part of a request body is still on its way and will not be used. It is discarded as it
    // arrives, so that the client gets to read this answer, and the connection is not reused.
    response.setHeader('Connection', 'close');
    request.resume();
  }
  sendJson(response, failure.status, { error: failure.message } satisfies ErrorBody);
}

function hasUnreadBody(request: IncomingMessage): boolean {
  const declaresBody =
    Number(request.headers['content-length']) > 0 ||
    request.headers['transfer-encoding'] !== undefined;
  return declaresBody && !request.complete;
}

function toHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) {
    return error;
  }
  if (error instanceof PayloadTooLargeError) {
    return new HttpError(413, error.message);
  }
  if (error instanceof RemoteNotebookMissingError) {
    return new HttpError(404, 'No such notebook');
  }
  if (error instanceof RemoteRejectedError) {
    return new HttpError(400, error.message);
  }
  if (error instanceof RemoteUnavailableError) {
    console.error('The notebook storage failed:', error);
    return new HttpError(503, 'The server could not reach its storage');
  }
  console.error('Unexpected failure while handling a request:', error);
  return new HttpError(500, 'Internal error');
}

function sendJson(response: ServerResponse, status: number, body: unknown): void {
  const encoded = Buffer.from(JSON.stringify(body), 'utf8');
  response.statusCode = status;
  response.setHeader('Content-Type', JSON_CONTENT_TYPE);
  response.setHeader('Content-Length', String(encoded.length));
  response.end(encoded);
}

function sendEmpty(response: ServerResponse, status: number): void {
  response.statusCode = status;
  response.end();
}

function assertMethod(method: string, allowedMethods: readonly string[]): void {
  if (!allowedMethods.includes(method)) {
    throw new HttpError(405, `${method} is not supported here`, {
      Allow: allowedMethods.join(', '),
    });
  }
}

function parseOffset(value: string | null): number {
  if (value === null || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new HttpError(400, 'An append needs ?offset=<non-negative integer>');
  }
  return Number(value);
}

function splitOnce(text: string, separator: string): [string, string] {
  const index = text.indexOf(separator);
  return index === -1 ? [text, ''] : [text.slice(0, index), text.slice(index + 1)];
}

function positiveInteger(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${name} must be a positive integer, got ${value}`);
  }
  return value;
}
