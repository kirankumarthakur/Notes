/**
 * Identifiers.
 *
 * Every id is 16 characters of lowercase Crockford base32 (80 random bits). Ids are branded so
 * that a `NodeId` cannot be passed where an `ElementId` is expected, at zero runtime cost. A
 * brand is a set of tags, so a `PageId` (tags `NodeId` and `PageId`) is usable as a `NodeId` but
 * not the reverse.
 */

/** The Web Crypto subset used here; present in browsers, workers and Node ≥ 19. */
declare const crypto: { getRandomValues<View extends ArrayBufferView>(view: View): View };

declare const brand: unique symbol;
type Brand<Value, Tag extends string> = Value & {
  readonly [brand]: { readonly [Key in Tag]: true };
};

/** One installation of Inkleaf (a browser profile on a device). Groups the segments it creates. */
export type ReplicaId = Brand<string, 'ReplicaId'>;
export type NotebookId = Brand<string, 'NotebookId'>;
/** A node of the notebook tree: a section or a page. */
export type NodeId = Brand<string, 'NodeId'>;
/** A page's node id; also the name of its directory under `pages/`. */
export type PageId = Brand<string, 'NodeId' | 'PageId'>;
/** An element on a page: stroke, text block or image. */
export type ElementId = Brand<string, 'ElementId'>;
/** Lowercase hex SHA-256 of an asset's bytes. */
export type AssetHash = Brand<string, 'AssetHash'>;

const ID_LENGTH = 16;
const CROCKFORD_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';
const ID_PATTERN = /^[0-9a-hjkmnp-tv-z]{16}$/;
const ASSET_HASH_PATTERN = /^[0-9a-f]{64}$/;

/** A random token of lowercase Crockford base32, 5 bits per character. */
export function createRandomToken(length: number): string {
  const randomBytes = new Uint8Array(length);
  crypto.getRandomValues(randomBytes);
  let token = '';
  for (const byte of randomBytes) {
    token += CROCKFORD_ALPHABET[byte & 31];
  }
  return token;
}

export const createReplicaId = (): ReplicaId => createRandomToken(ID_LENGTH) as ReplicaId;
export const createNotebookId = (): NotebookId => createRandomToken(ID_LENGTH) as NotebookId;
export const createNodeId = (): NodeId => createRandomToken(ID_LENGTH) as NodeId;
export const createPageId = (): PageId => createRandomToken(ID_LENGTH) as PageId;
export const createElementId = (): ElementId => createRandomToken(ID_LENGTH) as ElementId;

/** True for a well-formed 16-character id of any kind. */
export function isIdString(value: unknown): value is string {
  return typeof value === 'string' && ID_PATTERN.test(value);
}

export function isAssetHash(value: unknown): value is AssetHash {
  return typeof value === 'string' && ASSET_HASH_PATTERN.test(value);
}

function parseIdString(value: string, kindName: string): string {
  if (!isIdString(value)) {
    throw new RangeError(`Not a valid ${kindName}: ${JSON.stringify(value)}`);
  }
  return value;
}

/*
 * Parsers narrow an untrusted string (a file name, a URL segment, a stored key) to an id type.
 * Each throws RangeError for a malformed value. There is deliberately no `parsePageId`: whether a
 * node id names a page is a fact about the notebook index, established with `asPageId`.
 */
export const parseReplicaId = (value: string): ReplicaId =>
  parseIdString(value, 'replica id') as ReplicaId;
export const parseNotebookId = (value: string): NotebookId =>
  parseIdString(value, 'notebook id') as NotebookId;
export const parseNodeId = (value: string): NodeId => parseIdString(value, 'node id') as NodeId;
export const parseElementId = (value: string): ElementId =>
  parseIdString(value, 'element id') as ElementId;

export function parseAssetHash(value: string): AssetHash {
  if (!isAssetHash(value)) {
    throw new RangeError(`Not a valid asset hash: ${JSON.stringify(value)}`);
  }
  return value;
}

/**
 * Asserts that a node id names a page. Call it only where that is already established — the node
 * was read from the index with `kind === 'page'`, or the id is the name of a directory under
 * `pages/`.
 */
export const asPageId = (nodeId: NodeId): PageId => nodeId as string as PageId;
