import type { ByteRange, FileEntry } from '@inkleaf/storage';
import { assertStorePath } from './file-system-remote-store';
import {
  BINARY_CONTENT_TYPE,
  fileListRoute,
  fileRoute,
  formatRangeHeader,
  notebookRoute,
  OFFSET_PARAMETER,
  parseErrorBody,
  parseFileListBody,
  parseSizeBody,
} from './protocol';
import type { RemoteStore } from './remote-store';
import {
  OffsetMismatchError,
  RemoteNotebookMissingError,
  RemoteRejectedError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
} from './remote-store';

const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;

/** The part of `fetch` this adapter uses; injectable for tests. */
export type FetchFunction = (url: string, init: RequestInit) => Promise<Response>;

export interface HttpRemoteStoreOptions {
  /** Where the sync server is, e.g. `https://sync.example.org`. A path prefix is kept. */
  readonly baseUrl: string;
  /** The notebook this store is; one store serves exactly one notebook. */
  readonly notebookId: string;
  /** Sent as `Authorization: Bearer <token>` with every request. */
  readonly token: string;
  /** Defaults to the global `fetch`. */
  readonly fetch?: FetchFunction;
  /** A request that takes longer counts as the server being unavailable. Default 60 s. */
  readonly requestTimeoutMs?: number;
}

interface RequestOptions {
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: Uint8Array;
}

/**
 * The {@link RemoteStore} served by `apps/sync-server`, over `fetch` (low-level design §3.1).
 *
 * Status codes map to the port's errors: 401 and 403 to `RemoteUnauthorizedError`; 409 on an
 * append to `OffsetMismatchError` with the size the server reports; 404 to "no such file" for
 * reads and removals and to `RemoteNotebookMissingError` otherwise; any other 4xx to
 * `RemoteRejectedError`; network failures, timeouts, 408, 429, 5xx and answers that make no
 * sense to `RemoteUnavailableError`.
 */
export class HttpRemoteStore implements RemoteStore {
  private readonly baseUrl: string;
  private readonly notebookId: string;
  private readonly token: string;
  private readonly fetchFunction: FetchFunction;
  private readonly requestTimeoutMs: number;

  /** @throws RangeError when `baseUrl` is not an http(s) URL or the token is empty */
  constructor(options: HttpRemoteStoreOptions) {
    let url: URL;
    try {
      url = new URL(options.baseUrl);
    } catch {
      throw new RangeError(`Not a valid sync server URL: ${JSON.stringify(options.baseUrl)}`);
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new RangeError(`A sync server URL must be http or https, got ${url.protocol}`);
    }
    if (options.token === '') {
      throw new RangeError('A sync server access token must not be empty');
    }
    this.baseUrl = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
    this.notebookId = options.notebookId;
    this.token = options.token;
    this.fetchFunction = options.fetch ?? ((input, init) => fetch(input, init));
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  }

  async ensureNotebook(): Promise<void> {
    const response = await this.request('PUT', notebookRoute(this.notebookId));
    if (!response.ok) {
      throw await this.errorFor(response);
    }
    await discardBody(response);
  }

  async list(): Promise<FileEntry[]> {
    const response = await this.request('GET', fileListRoute(this.notebookId));
    if (!response.ok) {
      throw await this.errorFor(response);
    }
    const entries = parseFileListBody(await readJson(response));
    if (entries === null) {
      throw new RemoteUnavailableError('The sync server sent a file list that makes no sense');
    }
    return entries;
  }

  async read(path: string, range?: ByteRange): Promise<Uint8Array | null> {
    assertStorePath(path);
    const offset = range?.offset ?? 0;
    const length = range?.length;
    if (!isSize(offset) || (length !== undefined && !isSize(length))) {
      throw new RemoteRejectedError(`Not a valid byte range: ${JSON.stringify(range)}`);
    }
    // HTTP cannot ask for zero bytes; ask for one to learn whether the file exists.
    const rangeHeader = formatRangeHeader(
      length === undefined ? { offset } : { offset, length: Math.max(length, 1) },
    );
    const response = await this.request('GET', fileRoute(this.notebookId, path), {
      ...(rangeHeader === null ? {} : { headers: { Range: rangeHeader } }),
    });
    if (response.status === 404) {
      await discardBody(response);
      return null;
    }
    if (response.status === 416) {
      // The range starts at or past the end of a file that exists.
      await discardBody(response);
      return new Uint8Array(0);
    }
    if (!response.ok) {
      throw await this.errorFor(response);
    }
    const body = await readBytes(response);
    if (length === 0) {
      return new Uint8Array(0);
    }
    // 206 carries exactly the range; a server that ignored the header sends the whole file.
    const bytes = response.status === 206 ? body : body.subarray(Math.min(offset, body.length));
    return length !== undefined && bytes.length > length ? bytes.slice(0, length) : bytes;
  }

  async append(path: string, offset: number, bytes: Uint8Array): Promise<number> {
    assertStorePath(path);
    if (!isSize(offset)) {
      throw new RemoteRejectedError(`Not a valid append offset: ${String(offset)}`);
    }
    const route = `${fileRoute(this.notebookId, path)}?${OFFSET_PARAMETER}=${offset}`;
    const response = await this.request('POST', route, { body: bytes });
    if (response.status === 409) {
      const actualSize = parseSizeBody(await readJson(response));
      if (actualSize === null) {
        throw new RemoteUnavailableError('The sync server reported a conflict without a size');
      }
      throw new OffsetMismatchError(path, offset, actualSize);
    }
    if (!response.ok) {
      throw await this.errorFor(response);
    }
    const size = parseSizeBody(await readJson(response));
    if (size === null) {
      throw new RemoteUnavailableError('The sync server did not report the size after an append');
    }
    return size;
  }

  async writeWhole(path: string, bytes: Uint8Array): Promise<void> {
    assertStorePath(path);
    const response = await this.request('PUT', fileRoute(this.notebookId, path), { body: bytes });
    if (!response.ok) {
      throw await this.errorFor(response);
    }
    await discardBody(response);
  }

  async remove(path: string): Promise<void> {
    assertStorePath(path);
    const response = await this.request('DELETE', fileRoute(this.notebookId, path));
    if (!response.ok && response.status !== 404) {
      throw await this.errorFor(response);
    }
    await discardBody(response);
  }

  private async request(
    method: string,
    route: string,
    options: RequestOptions = {},
  ): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      ...options.headers,
    };
    const init: RequestInit = {
      method,
      headers,
      signal: AbortSignal.timeout(this.requestTimeoutMs),
      // The token is the only credential; cookies have no business here.
      credentials: 'omit',
      cache: 'no-store',
    };
    if (options.body !== undefined) {
      headers['Content-Type'] = BINARY_CONTENT_TYPE;
      init.body = toRequestBody(options.body);
    }
    try {
      return await this.fetchFunction(`${this.baseUrl}${route}`, init);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new RemoteUnavailableError(`The sync server could not be reached: ${detail}`, {
        cause: error,
      });
    }
  }

  /** The port error for a response that is not a success. Consumes the body. */
  private async errorFor(response: Response): Promise<Error> {
    const message = parseErrorBody(await readJson(response).catch(() => null));
    const { status } = response;
    if (status === 401 || status === 403) {
      return new RemoteUnauthorizedError();
    }
    if (status === 404) {
      return new RemoteNotebookMissingError();
    }
    if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
      return new RemoteRejectedError(message ?? `The sync server rejected the request (${status})`);
    }
    return new RemoteUnavailableError(
      `The sync server answered ${status}${message === null ? '' : `: ${message}`}`,
    );
  }
}

function isSize(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/** `fetch` wants a view over a plain `ArrayBuffer`; views over shared memory are copied. */
function toRequestBody(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer
    ? (bytes as Uint8Array<ArrayBuffer>)
    : new Uint8Array(bytes);
}

async function readBytes(response: Response): Promise<Uint8Array> {
  try {
    return new Uint8Array(await response.arrayBuffer());
  } catch (error) {
    throw new RemoteUnavailableError('The connection to the sync server was cut', {
      cause: error,
    });
  }
}

/** The response body as decoded JSON, or `null` when it is not JSON. */
async function readJson(response: Response): Promise<unknown> {
  const bytes = await readBytes(response);
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return null;
  }
}

/** Reads a body nobody needs, so the connection can be reused. */
async function discardBody(response: Response): Promise<void> {
  await response.arrayBuffer().catch(() => undefined);
}
