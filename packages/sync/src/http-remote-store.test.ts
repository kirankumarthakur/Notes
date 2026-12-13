import { describe, expect, it } from 'vitest';
import type { FetchFunction } from './http-remote-store';
import { HttpRemoteStore } from './http-remote-store';
import {
  OffsetMismatchError,
  RemoteNotebookMissingError,
  RemoteRejectedError,
  RemoteUnauthorizedError,
  RemoteUnavailableError,
} from './remote-store';

/*
 * The adapter against a scripted `fetch`: what it sends and how it reads each answer. The full
 * RemoteStore contract runs against a real server in apps/sync-server.
 */

const NOTEBOOK_ID = 'nnnnnnnnnnnnnnnn';
const SEGMENT = 'index/0123456789abcdef-000001-abcdefgh.ilog';
const SEGMENT_URL = `https://sync.example.org/v1/notebooks/${NOTEBOOK_ID}/files/${SEGMENT}`;

interface SentRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body: Uint8Array | null;
}

function createStore(
  respond: (request: SentRequest) => Response | Promise<Response>,
  baseUrl = 'https://sync.example.org',
): { store: HttpRemoteStore; requests: SentRequest[] } {
  const requests: SentRequest[] = [];
  const fetchFunction: FetchFunction = async (url, init) => {
    const request: SentRequest = {
      url,
      method: init.method ?? 'GET',
      headers: init.headers as Record<string, string>,
      body: init.body instanceof Uint8Array ? init.body : null,
    };
    requests.push(request);
    return respond(request);
  };
  const store = new HttpRemoteStore({
    baseUrl,
    notebookId: NOTEBOOK_ID,
    token: 'secret-token',
    fetch: fetchFunction,
  });
  return { store, requests };
}

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const bytes = (status: number, ...values: number[]): Response =>
  new Response(Uint8Array.from(values), { status });

describe('HttpRemoteStore — requests', () => {
  it('sends the bearer token with every request', async () => {
    const { store, requests } = createStore((request) =>
      request.method === 'GET' ? json(200, []) : new Response(null, { status: 204 }),
    );
    await store.ensureNotebook();
    await store.list();
    await store.remove(SEGMENT);
    expect(requests.map((request) => request.headers['Authorization'])).toEqual([
      'Bearer secret-token',
      'Bearer secret-token',
      'Bearer secret-token',
    ]);
  });

  it('addresses the routes of the protocol', async () => {
    const { store, requests } = createStore((request) => {
      if (request.method === 'POST') {
        return json(200, { size: 3 });
      }
      return request.url.endsWith('/files') ? json(200, []) : new Response(null, { status: 204 });
    });
    await store.ensureNotebook();
    await store.list();
    await store.append(SEGMENT, 0, Uint8Array.of(1, 2, 3));
    await store.writeWhole('inkleaf.json', Uint8Array.of(123, 125));
    await store.remove(SEGMENT);
    expect(requests.map((request) => `${request.method} ${request.url}`)).toEqual([
      `PUT https://sync.example.org/v1/notebooks/${NOTEBOOK_ID}`,
      `GET https://sync.example.org/v1/notebooks/${NOTEBOOK_ID}/files`,
      `POST ${SEGMENT_URL}?offset=0`,
      `PUT https://sync.example.org/v1/notebooks/${NOTEBOOK_ID}/files/inkleaf.json`,
      `DELETE ${SEGMENT_URL}`,
    ]);
    expect(requests[2]?.body).toEqual(Uint8Array.of(1, 2, 3));
    expect(requests[2]?.headers['Content-Type']).toBe('application/octet-stream');
  });

  it('keeps a path prefix of the base URL and ignores a trailing slash', async () => {
    const { store, requests } = createStore(() => json(200, []), 'http://localhost:8787/sync/');
    await store.list();
    expect(requests[0]?.url).toBe(`http://localhost:8787/sync/v1/notebooks/${NOTEBOOK_ID}/files`);
  });

  it('asks for exactly the range it needs', async () => {
    const { store, requests } = createStore(() => bytes(206, 1));
    await store.read(SEGMENT);
    await store.read(SEGMENT, { offset: 0 });
    await store.read(SEGMENT, { offset: 5 });
    await store.read(SEGMENT, { offset: 5, length: 10 });
    await store.read(SEGMENT, { length: 10 });
    await store.read(SEGMENT, { offset: 7, length: 0 });
    expect(requests.map((request) => request.headers['Range'])).toEqual([
      undefined,
      undefined,
      'bytes=5-',
      'bytes=5-14',
      'bytes=0-9',
      'bytes=7-7',
    ]);
  });

  it('rejects bad paths, offsets and ranges without a request', async () => {
    const { store, requests } = createStore(() => json(200, []));
    await expect(store.read('../escape')).rejects.toBeInstanceOf(RemoteRejectedError);
    await expect(store.read(`${SEGMENT}.tmp`)).rejects.toBeInstanceOf(RemoteRejectedError);
    await expect(store.remove('')).rejects.toBeInstanceOf(RemoteRejectedError);
    await expect(store.writeWhole('a//b', Uint8Array.of(1))).rejects.toBeInstanceOf(
      RemoteRejectedError,
    );
    await expect(store.append(SEGMENT, -1, Uint8Array.of(1))).rejects.toBeInstanceOf(
      RemoteRejectedError,
    );
    await expect(store.append(SEGMENT, 1.5, Uint8Array.of(1))).rejects.toBeInstanceOf(
      RemoteRejectedError,
    );
    await expect(store.read(SEGMENT, { offset: -1 })).rejects.toBeInstanceOf(RemoteRejectedError);
    await expect(store.read(SEGMENT, { length: 0.5 })).rejects.toBeInstanceOf(RemoteRejectedError);
    expect(requests).toEqual([]);
  });

  it.each(['not a url', 'ftp://example.org', 'file:///tmp'])(
    'refuses the base URL %j',
    (baseUrl) => {
      expect(
        () => new HttpRemoteStore({ baseUrl, notebookId: NOTEBOOK_ID, token: 'secret-token' }),
      ).toThrow(RangeError);
    },
  );

  it('refuses an empty token', () => {
    expect(
      () =>
        new HttpRemoteStore({ baseUrl: 'https://a.example', notebookId: NOTEBOOK_ID, token: '' }),
    ).toThrow(RangeError);
  });
});

describe('HttpRemoteStore — answers', () => {
  it('reads a 206 as the range and a 200 as the whole file', async () => {
    const partial = createStore(() => bytes(206, 6, 7, 8));
    expect(await partial.store.read(SEGMENT, { offset: 5, length: 3 })).toEqual(
      Uint8Array.of(6, 7, 8),
    );
    const whole = createStore(() => bytes(200, 1, 2, 3, 4, 5, 6, 7, 8, 9));
    expect(await whole.store.read(SEGMENT)).toEqual(Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8, 9));
    // A server that ignores Range sends everything; the adapter cuts out what was asked for.
    expect(await whole.store.read(SEGMENT, { offset: 5, length: 3 })).toEqual(
      Uint8Array.of(6, 7, 8),
    );
    expect(await whole.store.read(SEGMENT, { offset: 20 })).toEqual(new Uint8Array(0));
  });

  it('never returns more than was asked for', async () => {
    const { store } = createStore(() => bytes(206, 1, 2, 3, 4, 5));
    expect(await store.read(SEGMENT, { offset: 0, length: 2 })).toEqual(Uint8Array.of(1, 2));
  });

  it('reads 404 as a missing file and 416 as nothing left', async () => {
    const missing = createStore(() => json(404, { error: 'no such file' }));
    expect(await missing.store.read(SEGMENT)).toBeNull();
    expect(await missing.store.read(SEGMENT, { offset: 3, length: 0 })).toBeNull();
    await expect(missing.store.remove(SEGMENT)).resolves.toBeUndefined();
    const pastEnd = createStore(() => new Response(null, { status: 416 }));
    expect(await pastEnd.store.read(SEGMENT, { offset: 99 })).toEqual(new Uint8Array(0));
  });

  it('answers a zero-length read with nothing when the file exists', async () => {
    const { store } = createStore(() => bytes(206, 9));
    expect(await store.read(SEGMENT, { offset: 7, length: 0 })).toEqual(new Uint8Array(0));
  });

  it('returns the size after an append', async () => {
    const { store } = createStore(() => json(200, { size: 42 }));
    expect(await store.append(SEGMENT, 40, Uint8Array.of(1, 2))).toBe(42);
  });

  it('maps 409 on an append to OffsetMismatchError with the reported size', async () => {
    const { store } = createStore(() => json(409, { size: 17 }));
    const failure = await store
      .append(SEGMENT, 4, Uint8Array.of(1))
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(OffsetMismatchError);
    expect(failure).toMatchObject({ path: SEGMENT, expectedOffset: 4, actualSize: 17 });
  });

  it.each([401, 403])('maps %i to RemoteUnauthorizedError', async (status) => {
    const { store } = createStore(() => json(status, { error: 'no' }));
    await expect(store.list()).rejects.toBeInstanceOf(RemoteUnauthorizedError);
    await expect(store.read(SEGMENT)).rejects.toBeInstanceOf(RemoteUnauthorizedError);
    await expect(store.append(SEGMENT, 0, Uint8Array.of(1))).rejects.toBeInstanceOf(
      RemoteUnauthorizedError,
    );
    await expect(store.remove(SEGMENT)).rejects.toBeInstanceOf(RemoteUnauthorizedError);
    await expect(store.ensureNotebook()).rejects.toBeInstanceOf(RemoteUnauthorizedError);
  });

  it('maps 404 on listing and writing to RemoteNotebookMissingError', async () => {
    const { store } = createStore(() => json(404, { error: 'no such notebook' }));
    await expect(store.list()).rejects.toBeInstanceOf(RemoteNotebookMissingError);
    await expect(store.append(SEGMENT, 0, Uint8Array.of(1))).rejects.toBeInstanceOf(
      RemoteNotebookMissingError,
    );
    await expect(store.writeWhole('inkleaf.json', Uint8Array.of(1))).rejects.toBeInstanceOf(
      RemoteNotebookMissingError,
    );
  });

  it.each([400, 405, 413, 422])(
    'maps %i to RemoteRejectedError with the server message',
    async (status) => {
      const { store } = createStore(() => json(status, { error: 'the reason' }));
      const failure = await store
        .writeWhole('inkleaf.json', Uint8Array.of(1))
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(RemoteRejectedError);
      expect(failure).not.toBeInstanceOf(RemoteNotebookMissingError);
      expect((failure as Error).message).toBe('the reason');
    },
  );

  it.each([408, 429, 500, 502, 503, 301])('maps %i to RemoteUnavailableError', async (status) => {
    const { store } = createStore(() => new Response('<html>', { status }));
    await expect(store.list()).rejects.toBeInstanceOf(RemoteUnavailableError);
    await expect(store.append(SEGMENT, 0, Uint8Array.of(1))).rejects.toBeInstanceOf(
      RemoteUnavailableError,
    );
  });

  it('maps a network failure to RemoteUnavailableError and keeps the cause', async () => {
    const cause = new TypeError('fetch failed');
    const { store } = createStore(() => {
      throw cause;
    });
    const failure = await store.list().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(RemoteUnavailableError);
    expect((failure as Error).cause).toBe(cause);
  });

  it('maps answers that make no sense to RemoteUnavailableError', async () => {
    await expect(createStore(() => json(200, { files: [] })).store.list()).rejects.toBeInstanceOf(
      RemoteUnavailableError,
    );
    await expect(
      createStore(() => new Response('not json', { status: 200 })).store.list(),
    ).rejects.toBeInstanceOf(RemoteUnavailableError);
    await expect(
      createStore(() => json(200, { size: -4 })).store.append(SEGMENT, 0, Uint8Array.of(1)),
    ).rejects.toBeInstanceOf(RemoteUnavailableError);
    await expect(
      createStore(() => json(409, { error: 'conflict' })).store.append(
        SEGMENT,
        0,
        Uint8Array.of(1),
      ),
    ).rejects.toBeInstanceOf(RemoteUnavailableError);
  });

  it('gives up on a request that takes longer than the timeout', async () => {
    const store = new HttpRemoteStore({
      baseUrl: 'https://sync.example.org',
      notebookId: NOTEBOOK_ID,
      token: 'secret-token',
      requestTimeoutMs: 20,
      fetch: (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
        }),
    });
    await expect(store.list()).rejects.toBeInstanceOf(RemoteUnavailableError);
  });
});
