import type { AssetHash } from '@inkleaf/core';
import { isAssetHash } from '@inkleaf/core';
import type { NotebookFileSystem } from './file-system/notebook-file-system';
import { assetPath } from './layout';

const HEX_DIGITS = '0123456789abcdef';

function hasPlainBuffer(bytes: Uint8Array): bytes is Uint8Array<ArrayBuffer> {
  return bytes.buffer instanceof ArrayBuffer;
}

/** Lowercase hex SHA-256 of `bytes`: an asset's name. */
export async function hashAsset(bytes: Uint8Array): Promise<AssetHash> {
  // Web Crypto does not accept views over shared memory; those are copied first.
  const input = hasPlainBuffer(bytes) ? bytes : new Uint8Array(bytes);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', input));
  let hex = '';
  for (const byte of digest) {
    hex += (HEX_DIGITS[byte >> 4] as string) + (HEX_DIGITS[byte & 15] as string);
  }
  return hex as AssetHash;
}

/** True when `bytes` are the content the asset name `hash` promises. */
export async function isAssetContent(hash: AssetHash, bytes: Uint8Array): Promise<boolean> {
  return (await hashAsset(bytes)) === hash;
}

/**
 * The notebook's immutable, content-addressed blobs (format specification §6). An asset lives at
 * `assets/<first two hex digits>/<sha256>`, is written whole and atomically, and is only ever
 * handed out if its bytes still match its name.
 */
export class AssetStore {
  constructor(private readonly fileSystem: NotebookFileSystem) {}

  /**
   * Stores `bytes` and returns the hash that names them. Storing the same bytes again writes
   * nothing.
   *
   * `_mime` is accepted so that callers can pass the asset as they hold it, but it is not
   * stored: an asset is only bytes, and the element that references it records the type.
   */
  async put(bytes: Uint8Array, _mime?: string): Promise<AssetHash> {
    const hash = await hashAsset(bytes);
    const path = assetPath(hash);
    const existing = (await this.fileSystem.list(path)).find((entry) => entry.path === path);
    // A file of another size under this name cannot be the asset; replace it with the real one.
    if (existing === undefined || existing.size !== bytes.length) {
      await this.fileSystem.writeAtomic(path, bytes);
    }
    return hash;
  }

  /**
   * The asset's bytes, or `null` when it is not here (yet) or what is stored under its name does
   * not hash to it.
   * @throws RangeError when `hash` is not a SHA-256 hex string
   */
  async get(hash: AssetHash): Promise<Uint8Array | null> {
    assertAssetHash(hash);
    const bytes = await this.fileSystem.read(assetPath(hash));
    if (bytes === null || !(await isAssetContent(hash, bytes))) {
      return null;
    }
    return bytes;
  }

  /**
   * True when a file exists under the asset's name. Cheaper than {@link get}, which also
   * verifies the content.
   * @throws RangeError when `hash` is not a SHA-256 hex string
   */
  async has(hash: AssetHash): Promise<boolean> {
    assertAssetHash(hash);
    const path = assetPath(hash);
    return (await this.fileSystem.list(path)).some((entry) => entry.path === path);
  }
}

function assertAssetHash(hash: string): void {
  if (!isAssetHash(hash)) {
    throw new RangeError(`Not a valid asset hash: ${JSON.stringify(hash)}`);
  }
}
