import { MemoryFileSystem } from '@inkleaf/storage';
import { describe, expect, it } from 'vitest';
import { MemoryRemoteStore } from './memory-remote-store';
import { describeRemoteStoreContract } from './testing/remote-store-contract';

describeRemoteStoreContract('MemoryRemoteStore', async () => ({ store: new MemoryRemoteStore() }));

describe('MemoryRemoteStore', () => {
  it('exposes the files it holds', async () => {
    const fileSystem = new MemoryFileSystem();
    const store = new MemoryRemoteStore(fileSystem);
    await store.ensureNotebook();
    await store.append('index/0123456789abcdef-000001-abcdefgh.ilog', 0, Uint8Array.of(1, 2));
    expect(store.fileSystem).toBe(fileSystem);
    expect(await fileSystem.list('')).toEqual([
      { path: 'index/0123456789abcdef-000001-abcdefgh.ilog', size: 2 },
    ]);
  });
});
