import type { AssetHash } from '@inkleaf/core';
import { describe, expect, it } from 'vitest';
import { AssetStore, hashAsset, isAssetContent } from './asset-store';
import { MemoryFileSystem } from './file-system/memory-file-system';
import { CountingFileSystem } from './testing/counting-file-system';

const ABC_SHA256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' as AssetHash;
const EMPTY_SHA256 =
  'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855' as AssetHash;
const abc = (): Uint8Array => new TextEncoder().encode('abc');

describe('hashAsset', () => {
  it('computes lowercase hex SHA-256', async () => {
    expect(await hashAsset(abc())).toBe(ABC_SHA256);
    expect(await hashAsset(new Uint8Array(0))).toBe(EMPTY_SHA256);
  });

  it('hashes only the viewed part of a larger buffer', async () => {
    const backing = new TextEncoder().encode('xxabcxx');
    expect(await hashAsset(backing.subarray(2, 5))).toBe(ABC_SHA256);
  });

  it('checks content against a name', async () => {
    expect(await isAssetContent(ABC_SHA256, abc())).toBe(true);
    expect(await isAssetContent(ABC_SHA256, new TextEncoder().encode('abd'))).toBe(false);
  });
});

describe('AssetStore', () => {
  it('stores an asset under assets/<aa>/<sha256> and returns its hash', async () => {
    const fileSystem = new MemoryFileSystem();
    const store = new AssetStore(fileSystem);
    expect(await store.put(abc(), 'text/plain')).toBe(ABC_SHA256);
    expect(await fileSystem.list('')).toEqual([{ path: `assets/ba/${ABC_SHA256}`, size: 3 }]);
    expect(await store.get(ABC_SHA256)).toEqual(abc());
    expect(await store.has(ABC_SHA256)).toBe(true);
  });

  it('writes nothing when the asset is already there', async () => {
    const counting = new CountingFileSystem(new MemoryFileSystem());
    const store = new AssetStore(counting);
    await store.put(abc());
    counting.resetCounts();
    expect(await store.put(abc())).toBe(ABC_SHA256);
    expect(counting.bytesWritten).toBe(0);
  });

  it('returns null for an asset that is not there', async () => {
    const store = new AssetStore(new MemoryFileSystem());
    expect(await store.get(ABC_SHA256)).toBeNull();
    expect(await store.has(ABC_SHA256)).toBe(false);
  });

  it('never returns bytes that do not hash to the name', async () => {
    const fileSystem = new MemoryFileSystem();
    const store = new AssetStore(fileSystem);
    await fileSystem.writeAtomic(`assets/ba/${ABC_SHA256}`, new TextEncoder().encode('abd'));
    expect(await store.get(ABC_SHA256)).toBeNull();

    // A truncated copy under the right name is repaired by the next put.
    await fileSystem.writeAtomic(`assets/ba/${ABC_SHA256}`, new TextEncoder().encode('ab'));
    expect(await store.get(ABC_SHA256)).toBeNull();
    await store.put(abc());
    expect(await store.get(ABC_SHA256)).toEqual(abc());
  });

  it('rejects a malformed hash instead of building a path from it', async () => {
    const store = new AssetStore(new MemoryFileSystem());
    for (const hash of ['', 'abc', '../../inkleaf.json', ABC_SHA256.toUpperCase()]) {
      await expect(store.get(hash as AssetHash)).rejects.toBeInstanceOf(RangeError);
      await expect(store.has(hash as AssetHash)).rejects.toBeInstanceOf(RangeError);
    }
  });

  it('stores large and empty assets', async () => {
    const store = new AssetStore(new MemoryFileSystem());
    const large = Uint8Array.from({ length: 300_000 }, (_, index) => (index * 31) % 256);
    const hash = await store.put(large, 'image/png');
    expect(await store.get(hash)).toEqual(large);
    expect(await store.put(new Uint8Array(0))).toBe(EMPTY_SHA256);
    expect(await store.get(EMPTY_SHA256)).toEqual(new Uint8Array(0));
  });
});
