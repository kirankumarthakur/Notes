import {
  encodeSealRecord,
  encodeSegmentHeader,
  encodeSupersedesRecord,
  encodeUpdateRecord,
  fileNameOfPath,
} from '@inkleaf/storage';

/*
 * Hand-made segment files for tests that care about bytes and file sets rather than documents.
 * The payloads are filler: valid records around bytes no CRDT would accept.
 */

export const FIXTURE_REPLICA_ID = '0123456789abcdef';
export const OTHER_FIXTURE_REPLICA_ID = 'zyxwvtsrqpnmkjhg';
export const FIXTURE_PAGE_ID = 'pppppppppppppppp';
export const FIXTURE_PAGE_DIRECTORY = `pages/${FIXTURE_PAGE_ID}`;

const NONCE_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

/** A well-formed segment path; the nonce is derived from the number so paths are stable. */
export function fixtureSegmentPath(
  directory: string,
  segmentNumber: number,
  kind: 'log' | 'snapshot' = 'log',
  replicaId: string = FIXTURE_REPLICA_ID,
): string {
  const nonce = (NONCE_ALPHABET[segmentNumber % NONCE_ALPHABET.length] as string).repeat(8);
  const extension = kind === 'log' ? 'ilog' : 'isnap';
  return `${directory}/${replicaId}-${String(segmentNumber).padStart(6, '0')}-${nonce}.${extension}`;
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

/** `length` bytes that differ from position to position and from seed to seed. */
export function fillerBytes(length: number, seed = 0): Uint8Array {
  return Uint8Array.from({ length }, (_, index) => (seed * 31 + index * 7 + (index >> 8)) % 256);
}

/** An unsealed log segment whose single `UPDATE` record carries `payloadBytes` of filler. */
export function logSegmentBytes(payloadBytes: number, seed = 0): Uint8Array {
  return concatBytes(encodeSegmentHeader(), encodeUpdateRecord(fillerBytes(payloadBytes, seed)));
}

/** A complete snapshot segment superseding `supersededPaths` (their file names are recorded). */
export function snapshotSegmentBytes(
  supersededPaths: readonly string[],
  payloadBytes = 16,
  seed = 0,
): Uint8Array {
  return concatBytes(
    encodeSegmentHeader(),
    encodeSupersedesRecord(supersededPaths.map(fileNameOfPath)),
    encodeUpdateRecord(fillerBytes(payloadBytes, seed)),
    encodeSealRecord(),
  );
}
