import { describe, expect, it } from 'vitest';
import { MemoryRemoteStore } from '../memory-remote-store';
import { RemoteUnavailableError } from '../remote-store';
import type { RemoteFault } from './faulty-remote-store';
import { FaultyRemoteStore } from './faulty-remote-store';

const SEGMENT = 'index/0123456789abcdef-000001-abcdefgh.ilog';
const BYTES = Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8);

async function createStores(fault: RemoteFault | null): Promise<{
  inner: MemoryRemoteStore;
  faulty: FaultyRemoteStore;
}> {
  const inner = new MemoryRemoteStore();
  await inner.ensureNotebook();
  const faulty = new FaultyRemoteStore(inner, (call) => (call.method === 'append' ? fault : null));
  return { inner, faulty };
}

describe('FaultyRemoteStore', () => {
  it('passes calls through and records them when nothing goes wrong', async () => {
    const { inner, faulty } = await createStores(null);
    expect(await faulty.append(SEGMENT, 0, BYTES)).toBe(8);
    expect(await faulty.read(SEGMENT, { offset: 2, length: 3 })).toEqual(Uint8Array.of(3, 4, 5));
    expect(await faulty.list()).toEqual(await inner.list());
    await faulty.remove(SEGMENT);
    expect(faulty.calls).toEqual([
      { method: 'append', path: SEGMENT, offset: 0, byteCount: 8 },
      { method: 'read', path: SEGMENT, offset: 2, byteCount: 3 },
      { method: 'list', path: null },
      { method: 'remove', path: SEGMENT },
    ]);
  });

  it('drops a request without touching the store', async () => {
    const { inner, faulty } = await createStores({ kind: 'drop-request' });
    await expect(faulty.append(SEGMENT, 0, BYTES)).rejects.toBeInstanceOf(RemoteUnavailableError);
    expect(await inner.read(SEGMENT)).toBeNull();
  });

  it('drops a response after the store has done the work', async () => {
    const { inner, faulty } = await createStores({ kind: 'drop-response' });
    await expect(faulty.append(SEGMENT, 0, BYTES)).rejects.toBeInstanceOf(RemoteUnavailableError);
    expect(await inner.read(SEGMENT)).toEqual(BYTES);
  });

  it('delivers a request twice and answers with the first result', async () => {
    const { inner, faulty } = await createStores({ kind: 'duplicate' });
    expect(await faulty.append(SEGMENT, 0, BYTES)).toBe(8);
    expect(await inner.read(SEGMENT)).toEqual(BYTES);
  });

  it('cuts an append short, leaving a prefix behind', async () => {
    const { inner, faulty } = await createStores({ kind: 'cut-short', keepFraction: 0.5 });
    await expect(faulty.append(SEGMENT, 0, BYTES)).rejects.toBeInstanceOf(RemoteUnavailableError);
    expect(await inner.read(SEGMENT)).toEqual(BYTES.slice(0, 4));
  });
});
