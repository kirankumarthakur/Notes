import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { request as sendHttpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assetPath, hashAsset, MANIFEST_PATH } from '@inkleaf/storage';
import {
  HttpRemoteStore,
  OffsetMismatchError,
  RemoteRejectedError,
  RemoteUnauthorizedError,
} from '@inkleaf/sync';
import { describeRemoteStoreContract } from '@inkleaf/sync/testing';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { SyncServer, SyncServerOptions } from './sync-server';
import { createSyncServer } from './sync-server';

const TOKEN = 'correct-horse-battery-staple';
const NOTEBOOK_ID = 'nnnnnnnnnnnnnnnn';
const SEGMENT = 'index/0123456789abcdef-000001-abcdefgh.ilog';

interface RunningServer {
  readonly server: SyncServer;
  readonly baseUrl: string;
  readonly port: number;
  readonly dataDirectory: string;
  readonly store: HttpRemoteStore;
  stop(): Promise<void>;
}

async function startServer(options: Partial<SyncServerOptions> = {}): Promise<RunningServer> {
  const dataDirectory = await mkdtemp(join(tmpdir(), 'inkleaf-sync-server-'));
  const server = createSyncServer({ dataDirectory, token: TOKEN, ...options });
  const { port } = await server.listen();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    server,
    baseUrl,
    port,
    dataDirectory,
    store: new HttpRemoteStore({ baseUrl, notebookId: NOTEBOOK_ID, token: TOKEN }),
    stop: async () => {
      await server.close();
      await rm(dataDirectory, { recursive: true, force: true });
    },
  };
}

const sequentialBytes = (length: number, start = 0): Uint8Array<ArrayBuffer> =>
  Uint8Array.from({ length }, (_, index) => (start + index) % 251);

describeRemoteStoreContract('HttpRemoteStore against the sync server', async () => {
  const running = await startServer();
  return { store: running.store, dispose: running.stop };
});

describe('sync server', () => {
  let running: RunningServer;

  beforeEach(async () => {
    running = await startServer({ allowedOrigin: 'https://notes.example.org' });
    await running.store.ensureNotebook();
  });

  afterEach(async () => {
    await running.stop();
  });

  const url = (path: string): string => `${running.baseUrl}${path}`;
  const fileUrl = (path: string): string => url(`/v1/notebooks/${NOTEBOOK_ID}/files/${path}`);
  const authorized = { Authorization: `Bearer ${TOKEN}` };

  /** A request exactly as written: `fetch` would normalise `..` away before sending it. */
  const rawRequest = (
    method: string,
    path: string,
    headers: Record<string, string> = authorized,
  ): Promise<number> =>
    new Promise((resolve, reject) => {
      const request = sendHttpRequest(
        { host: '127.0.0.1', port: running.port, method, path, headers },
        (response) => {
          response.resume();
          response.on('end', () => resolve(response.statusCode ?? 0));
        },
      );
      request.on('error', reject);
      request.end();
    });

  describe('authentication', () => {
    it.each([
      ['no header', {}],
      ['a wrong token', { Authorization: 'Bearer wrong-horse-battery-staple' }],
      ['a prefix of the token', { Authorization: `Bearer ${TOKEN.slice(0, -1)}` }],
      ['the token with more after it', { Authorization: `Bearer ${TOKEN}x` }],
      ['another scheme', { Authorization: `Basic ${TOKEN}` }],
      ['the bare token', { Authorization: TOKEN }],
    ])('answers 401 to %s, on every route', async (_name, headers: Record<string, string>) => {
      const responses = await Promise.all([
        fetch(url(`/v1/notebooks/${NOTEBOOK_ID}`), { method: 'PUT', headers }),
        fetch(url(`/v1/notebooks/${NOTEBOOK_ID}/files`), { headers }),
        fetch(fileUrl(SEGMENT), { headers }),
        fetch(`${fileUrl(SEGMENT)}?offset=0`, {
          method: 'POST',
          headers,
          body: sequentialBytes(4),
        }),
        fetch(fileUrl(MANIFEST_PATH), { method: 'PUT', headers, body: sequentialBytes(4) }),
        fetch(fileUrl(SEGMENT), { method: 'DELETE', headers }),
        fetch(url('/nowhere'), { headers }),
      ]);
      expect(responses.map((response) => response.status)).toEqual([
        401, 401, 401, 401, 401, 401, 401,
      ]);
      expect(responses[0]?.headers.get('WWW-Authenticate')).toBe('Bearer');
      expect(await running.store.list()).toEqual([]);
    });

    it('does not reveal whether a file exists without the token', async () => {
      await running.store.append(SEGMENT, 0, sequentialBytes(10));
      const response = await fetch(fileUrl(SEGMENT));
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: 'Missing or wrong access token' });
    });

    it('surfaces a wrong token as RemoteUnauthorizedError', async () => {
      const store = new HttpRemoteStore({
        baseUrl: running.baseUrl,
        notebookId: NOTEBOOK_ID,
        token: 'wrong-horse-battery-staple',
      });
      await expect(store.list()).rejects.toBeInstanceOf(RemoteUnauthorizedError);
      await expect(store.append(SEGMENT, 0, sequentialBytes(4))).rejects.toBeInstanceOf(
        RemoteUnauthorizedError,
      );
    });

    it('accepts the scheme in any letter case', async () => {
      const response = await fetch(url(`/v1/notebooks/${NOTEBOOK_ID}/files`), {
        headers: { Authorization: `bearer ${TOKEN}` },
      });
      expect(response.status).toBe(200);
    });
  });

  describe('CORS', () => {
    it('answers a preflight from the configured origin without a token', async () => {
      const response = await fetch(fileUrl(SEGMENT), {
        method: 'OPTIONS',
        headers: {
          Origin: 'https://notes.example.org',
          'Access-Control-Request-Method': 'POST',
          'Access-Control-Request-Headers': 'authorization, content-type',
        },
      });
      expect(response.status).toBe(204);
      expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://notes.example.org');
      expect(response.headers.get('Access-Control-Allow-Methods')).toContain('POST');
      expect(response.headers.get('Access-Control-Allow-Headers')).toContain('Authorization');
      expect(response.headers.get('Access-Control-Allow-Headers')).toContain('Range');
      expect(response.headers.get('Vary')).toBe('Origin');
    });

    it('allows the configured origin on real responses, errors included', async () => {
      const headers = { ...authorized, Origin: 'https://notes.example.org' };
      const listing = await fetch(url(`/v1/notebooks/${NOTEBOOK_ID}/files`), { headers });
      expect(listing.headers.get('Access-Control-Allow-Origin')).toBe('https://notes.example.org');
      const unauthorized = await fetch(url(`/v1/notebooks/${NOTEBOOK_ID}/files`), {
        headers: { Origin: 'https://notes.example.org' },
      });
      expect(unauthorized.status).toBe(401);
      expect(unauthorized.headers.get('Access-Control-Allow-Origin')).toBe(
        'https://notes.example.org',
      );
    });

    it('allows no other origin', async () => {
      const headers = { ...authorized, Origin: 'https://evil.example' };
      const response = await fetch(url(`/v1/notebooks/${NOTEBOOK_ID}/files`), { headers });
      expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
      const preflight = await fetch(fileUrl(SEGMENT), { method: 'OPTIONS', headers });
      expect(preflight.headers.get('Access-Control-Allow-Origin')).toBeNull();
    });

    it('sends no CORS headers at all unless an origin is configured', async () => {
      const plain = await startServer();
      try {
        const response = await fetch(`${plain.baseUrl}/v1/notebooks/${NOTEBOOK_ID}`, {
          method: 'PUT',
          headers: { ...authorized, Origin: 'https://notes.example.org' },
        });
        expect(response.status).toBe(204);
        expect(response.headers.get('Access-Control-Allow-Origin')).toBeNull();
        expect(response.headers.get('Vary')).toBeNull();
      } finally {
        await plain.stop();
      }
    });
  });

  describe('routes and paths', () => {
    it('keeps each notebook in its own directory under the data directory', async () => {
      await running.store.append(SEGMENT, 0, sequentialBytes(10));
      const onDisk = await readFile(
        join(running.dataDirectory, NOTEBOOK_ID, ...SEGMENT.split('/')),
      );
      expect(new Uint8Array(onDisk)).toEqual(sequentialBytes(10));

      const other = new HttpRemoteStore({
        baseUrl: running.baseUrl,
        notebookId: 'mmmmmmmmmmmmmmmm',
        token: TOKEN,
      });
      await other.ensureNotebook();
      expect(await other.list()).toEqual([]);
      expect(await other.read(SEGMENT)).toBeNull();
    });

    it.each(['short', 'UPPERCASEUPPERCA', '..', 'nnnnnnnnnnnnnnnn.', '%2e%2e'])(
      'rejects the notebook id %j',
      async (notebookId) => {
        expect(await rawRequest('PUT', `/v1/notebooks/${notebookId}`)).toBe(400);
        expect(await rawRequest('GET', `/v1/notebooks/${notebookId}/files`)).toBe(400);
      },
    );

    it.each([
      `/v1/notebooks/${NOTEBOOK_ID}/files/../../escape`,
      `/v1/notebooks/${NOTEBOOK_ID}/files/a/../b`,
      `/v1/notebooks/${NOTEBOOK_ID}/files/%2e%2e/escape`,
      `/v1/notebooks/${NOTEBOOK_ID}/files/a//b`,
      `/v1/notebooks/${NOTEBOOK_ID}/files/back%5Cslash`,
      `/v1/notebooks/${NOTEBOOK_ID}/files/.hidden`,
      `/v1/notebooks/${NOTEBOOK_ID}/files/index/x.tmp`,
    ])('rejects the path in %s with 400', async (path) => {
      expect(await rawRequest('GET', path)).toBe(400);
      expect(await rawRequest('DELETE', path)).toBe(400);
    });

    it.each([
      `/v1/notebooks/${NOTEBOOK_ID}/files/encoded%2Fslash`,
      `/v1/notebooks/${NOTEBOOK_ID}/files/bad%zz`,
      `/v1/notebooks/${NOTEBOOK_ID}/other`,
      '/v1/notebooks',
      '/',
    ])('answers 404 to %s', async (path) => {
      expect(await rawRequest('GET', path)).toBe(404);
    });

    it('never writes outside the notebook directory', async () => {
      await rawRequest('PUT', `/v1/notebooks/${NOTEBOOK_ID}/files/../../escape.json`);
      await rawRequest('POST', `/v1/notebooks/${NOTEBOOK_ID}/files/../${SEGMENT}?offset=0`);
      await expect(stat(join(running.dataDirectory, 'escape.json'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
      await expect(stat(join(running.dataDirectory, 'index'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    });

    it('answers 405 with the allowed methods', async () => {
      const onNotebook = await fetch(url(`/v1/notebooks/${NOTEBOOK_ID}`), { headers: authorized });
      expect(onNotebook.status).toBe(405);
      expect(onNotebook.headers.get('Allow')).toBe('PUT');
      const onList = await fetch(url(`/v1/notebooks/${NOTEBOOK_ID}/files`), {
        method: 'DELETE',
        headers: authorized,
      });
      expect(onList.status).toBe(405);
      const onFile = await fetch(fileUrl(SEGMENT), { method: 'PATCH', headers: authorized });
      expect(onFile.status).toBe(405);
      expect(onFile.headers.get('Allow')).toBe('GET, POST, PUT, DELETE');
    });

    it('answers 404 for files of a notebook that was never created', async () => {
      const base = url('/v1/notebooks/mmmmmmmmmmmmmmmm/files');
      expect((await fetch(base, { headers: authorized })).status).toBe(404);
      expect((await fetch(`${base}/${SEGMENT}`, { headers: authorized })).status).toBe(404);
      const append = await fetch(`${base}/${SEGMENT}?offset=0`, {
        method: 'POST',
        headers: authorized,
        body: sequentialBytes(4),
      });
      expect(append.status).toBe(404);
      await expect(stat(join(running.dataDirectory, 'mmmmmmmmmmmmmmmm'))).rejects.toMatchObject({
        code: 'ENOENT',
      });
    });
  });

  describe('appends', () => {
    it('answers 409 with the actual size on an offset mismatch and writes nothing', async () => {
      await running.store.append(SEGMENT, 0, sequentialBytes(10));
      const response = await fetch(`${fileUrl(SEGMENT)}?offset=4`, {
        method: 'POST',
        headers: authorized,
        body: sequentialBytes(3),
      });
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ size: 10 });
      expect(await running.store.read(SEGMENT)).toEqual(sequentialBytes(10));
    });

    it.each(['', '?offset=', '?offset=-1', '?offset=1.5', '?offset=abc', '?offset=1e2', '?size=0'])(
      'rejects an append with the query %j',
      async (query) => {
        const response = await fetch(`${fileUrl(SEGMENT)}${query}`, {
          method: 'POST',
          headers: authorized,
          body: sequentialBytes(3),
        });
        expect(response.status).toBe(400);
        expect(await running.store.read(SEGMENT)).toBeNull();
      },
    );

    it('serialises appends to one path: of many racing writers each offset is won once', async () => {
      const writers = 8;
      const rounds = 5;
      const write = async (writer: number): Promise<number> => {
        let wins = 0;
        let offset = 0;
        while (offset < rounds * 4) {
          try {
            offset = await running.store.append(SEGMENT, offset, Uint8Array.of(writer, 0, 0, 0));
            wins += 1;
          } catch (error) {
            if (!(error instanceof OffsetMismatchError)) {
              throw error;
            }
            offset = error.actualSize;
          }
        }
        return wins;
      };
      const wins = await Promise.all(Array.from({ length: writers }, (_, writer) => write(writer)));
      expect(wins.reduce((total, count) => total + count, 0)).toBe(rounds);
      const bytes = await running.store.read(SEGMENT);
      expect(bytes?.length).toBe(rounds * 4);
      // Every record is whole: no two appends interleaved.
      for (let record = 0; record < rounds; record += 1) {
        expect(bytes?.slice(record * 4 + 1, record * 4 + 4)).toEqual(Uint8Array.of(0, 0, 0));
      }
    });

    it('refuses a body over the append limit and writes nothing', async () => {
      const small = await startServer({ maxAppendBytes: 1000 });
      try {
        await small.store.ensureNotebook();
        expect(await small.store.append(SEGMENT, 0, sequentialBytes(1000))).toBe(1000);
        const failure = await small.store
          .append(SEGMENT, 1000, sequentialBytes(1001))
          .catch((error: unknown) => error);
        expect(failure).toBeInstanceOf(RemoteRejectedError);
        expect((failure as Error).message).toContain('1000 bytes');
        expect((await small.store.read(SEGMENT))?.length).toBe(1000);
      } finally {
        await small.stop();
      }
    });

    it('refuses a body that grows past the limit without declaring its length', async () => {
      const small = await startServer({ maxAppendBytes: 1000 });
      try {
        await small.store.ensureNotebook();
        const status = await new Promise<number>((resolve, reject) => {
          const request = sendHttpRequest(
            {
              host: '127.0.0.1',
              port: small.port,
              method: 'POST',
              path: `/v1/notebooks/${NOTEBOOK_ID}/files/${SEGMENT}?offset=0`,
              headers: { ...authorized, 'Transfer-Encoding': 'chunked' },
            },
            (response) => {
              response.resume();
              response.on('end', () => resolve(response.statusCode ?? 0));
            },
          );
          request.on('error', reject);
          request.write(sequentialBytes(600));
          request.write(sequentialBytes(600));
          request.end();
        });
        expect(status).toBe(413);
        expect(await small.store.read(SEGMENT)).toBeNull();
      } finally {
        await small.stop();
      }
    });

    it('applies nothing of a request whose body is cut off', async () => {
      await new Promise<void>((resolve) => {
        const request = sendHttpRequest({
          host: '127.0.0.1',
          port: running.port,
          method: 'POST',
          path: `/v1/notebooks/${NOTEBOOK_ID}/files/${SEGMENT}?offset=0`,
          headers: { ...authorized, 'Content-Length': '5000' },
        });
        request.on('error', () => resolve());
        request.on('close', () => resolve());
        request.write(sequentialBytes(2000), () => {
          request.destroy();
        });
      });
      // The server notices the dead connection asynchronously; a later request sees the outcome.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(await running.store.read(SEGMENT)).toBeNull();
      expect(await running.store.append(SEGMENT, 0, sequentialBytes(8))).toBe(8);
    });
  });

  describe('whole-file writes', () => {
    it('verifies an asset against the hash in its path', async () => {
      const bytes = sequentialBytes(4000);
      const path = assetPath(await hashAsset(bytes));
      const wrong = await fetch(fileUrl(path), {
        method: 'PUT',
        headers: authorized,
        body: sequentialBytes(4000, 1),
      });
      expect(wrong.status).toBe(400);
      expect(await running.store.read(path)).toBeNull();
      const right = await fetch(fileUrl(path), { method: 'PUT', headers: authorized, body: bytes });
      expect(right.status).toBe(204);
      expect(await running.store.read(path)).toEqual(bytes);
    });

    it('refuses to replace a segment, so nothing is ever truncated', async () => {
      await running.store.append(SEGMENT, 0, sequentialBytes(100));
      const response = await fetch(fileUrl(SEGMENT), {
        method: 'PUT',
        headers: authorized,
        body: sequentialBytes(2),
      });
      expect(response.status).toBe(400);
      const restart = await fetch(`${fileUrl(SEGMENT)}?offset=0`, {
        method: 'POST',
        headers: authorized,
        body: sequentialBytes(2),
      });
      expect(restart.status).toBe(409);
      expect(await running.store.read(SEGMENT)).toEqual(sequentialBytes(100));
    });

    it('refuses a body over the whole-file limit', async () => {
      const small = await startServer({ maxWholeFileBytes: 500, maxAppendBytes: 5000 });
      try {
        await small.store.ensureNotebook();
        const bytes = sequentialBytes(501);
        const path = assetPath(await hashAsset(bytes));
        await expect(small.store.writeWhole(path, bytes)).rejects.toBeInstanceOf(
          RemoteRejectedError,
        );
        expect(await small.store.list()).toEqual([]);
      } finally {
        await small.stop();
      }
    });
  });

  describe('reads', () => {
    it('answers a ranged read with 206 and the range it covers', async () => {
      await running.store.append(SEGMENT, 0, sequentialBytes(100));
      const response = await fetch(fileUrl(SEGMENT), {
        headers: { ...authorized, Range: 'bytes=10-19' },
      });
      expect(response.status).toBe(206);
      expect(response.headers.get('Content-Range')).toBe('bytes 10-19/100');
      expect(response.headers.get('Content-Length')).toBe('10');
      expect(response.headers.get('Content-Type')).toBe('application/octet-stream');
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(sequentialBytes(10, 10));
    });

    it('clamps a range to the file and answers 416 past its end', async () => {
      await running.store.append(SEGMENT, 0, sequentialBytes(100));
      const clamped = await fetch(fileUrl(SEGMENT), {
        headers: { ...authorized, Range: 'bytes=90-500' },
      });
      expect(clamped.headers.get('Content-Range')).toBe('bytes 90-99/100');
      expect((await clamped.arrayBuffer()).byteLength).toBe(10);
      const pastEnd = await fetch(fileUrl(SEGMENT), {
        headers: { ...authorized, Range: 'bytes=100-' },
      });
      expect(pastEnd.status).toBe(416);
      expect(pastEnd.headers.get('Content-Range')).toBe('bytes */100');
    });

    it('answers a Range it does not understand with the whole file', async () => {
      await running.store.append(SEGMENT, 0, sequentialBytes(100));
      const response = await fetch(fileUrl(SEGMENT), {
        headers: { ...authorized, Range: 'bytes=-10' },
      });
      expect(response.status).toBe(200);
      expect((await response.arrayBuffer()).byteLength).toBe(100);
    });

    it('serves a file larger than one slice whole and in ranges', async () => {
      const bytes = Uint8Array.from({ length: 2_500_000 }, (_, index) => (index * 31) % 256);
      const path = assetPath(await hashAsset(bytes));
      await running.store.writeWhole(path, bytes);
      expect(await running.store.read(path)).toEqual(bytes);
      expect(await running.store.read(path, { offset: 1_000_000, length: 1_200_000 })).toEqual(
        bytes.slice(1_000_000, 2_200_000),
      );
    });

    it('marks every response as not to be cached or sniffed', async () => {
      const response = await fetch(url(`/v1/notebooks/${NOTEBOOK_ID}/files`), {
        headers: authorized,
      });
      expect(response.headers.get('Cache-Control')).toBe('no-store');
      expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    });
  });
});

describe('createSyncServer', () => {
  it('refuses an empty token and nonsensical limits', () => {
    expect(() => createSyncServer({ dataDirectory: '/tmp/x', token: '' })).toThrow(RangeError);
    expect(() =>
      createSyncServer({ dataDirectory: '/tmp/x', token: TOKEN, maxAppendBytes: 0 }),
    ).toThrow(RangeError);
    expect(() =>
      createSyncServer({ dataDirectory: '/tmp/x', token: TOKEN, maxWholeFileBytes: 1.5 }),
    ).toThrow(RangeError);
  });

  it('creates the data directory when the first notebook is created', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'inkleaf-sync-server-'));
    const dataDirectory = join(parent, 'not', 'yet', 'there');
    const server = createSyncServer({ dataDirectory, token: TOKEN });
    try {
      const { port } = await server.listen();
      const store = new HttpRemoteStore({
        baseUrl: `http://127.0.0.1:${port}`,
        notebookId: NOTEBOOK_ID,
        token: TOKEN,
      });
      await store.ensureNotebook();
      expect((await stat(join(dataDirectory, NOTEBOOK_ID))).isDirectory()).toBe(true);
    } finally {
      await server.close();
      await rm(parent, { recursive: true, force: true });
    }
  });
});
