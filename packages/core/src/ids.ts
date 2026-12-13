/**
 * Identifiers.
 *
 * Every id is 16 characters of lowercase Crockford base32 (80 random bits). Ids are branded so
 * that a `PageId` cannot be passed where an `ElementId` is expected, at zero runtime cost.
 */

/** The Web Crypto subset used here; present in browsers, workers and Node ≥ 19. */
declare const crypto: { getRandomValues<View extends ArrayBufferView>(view: View): View };

declare const brand: unique symbol;
type Brand<Value, Name extends string> = Value & { readonly [brand]: Name };

/** One installation of Inkleaf writing to a notebook. Owns the files whose names start with it. */
export type ReplicaId = Brand<string, 'ReplicaId'>;
export type NotebookId = Brand<string, 'NotebookId'>;
/** A node of the notebook tree: a section or a page. */
export type NodeId = Brand<string, 'NodeId'>;
/** A page's node id; also the name of its directory under `pages/`. */
export type PageId = NodeId & Brand<string, 'PageId'>;
/** An element on a page: stroke, text block or image. */
export type ElementId = Brand<string, 'ElementId'>;
/** Lowercase hex SHA-256 of an asset's bytes. */
export type AssetHash = Brand<string, 'AssetHash'>;

const ID_LENGTH = 16;
const CROCKFORD_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
const ID_PATTERN = /^[0-9a-hjkmnp-tv-z]{16}$/;
const ASSET_HASH_PATTERN = /^[0-9a-f]{64}$/;

/** Returns a fresh random id. Use the typed wrappers below at call sites. */
export function createId(): string {
  const randomBytes = new Uint8Array(ID_LENGTH);
  crypto.getRandomValues(randomBytes);
  let id = '';
  for (const byte of randomBytes) {
    // 5 bits per character; the top 3 bits of each byte are discarded.
    id += CROCKFORD_ALPHABET[byte & 31];
  }
  return id;
}

export function isId(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

export function isAssetHash(value: unknown): value is AssetHash {
  return typeof value === 'string' && ASSET_HASH_PATTERN.test(value);
}

export const createReplicaId = (): ReplicaId => createId() as ReplicaId;
export const createNotebookId = (): NotebookId => createId() as NotebookId;
export const createNodeId = (): NodeId => createId() as NodeId;
export const createPageId = (): PageId => createId() as PageId;
export const createElementId = (): ElementId => createId() as ElementId;

/**
 * Narrows an untrusted string (a file name, a URL segment) to an id type.
 * @throws RangeError if the value is not a well-formed id.
 */
export function parseId<Id extends string>(value: string): Id {
  if (!isId(value)) {
    throw new RangeError(`Not a valid id: ${JSON.stringify(value)}`);
  }
  return value as Id;
}
