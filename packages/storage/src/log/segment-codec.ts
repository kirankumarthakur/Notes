import { ByteDecodeError, ByteReader, ByteWriter } from '@inkleaf/core';
import { parseSegmentFileName } from '../layout';
import { crc32c } from './crc32c';

/*
 * The container shared by log and snapshot segments (format specification §3):
 *
 *   segment := header record*
 *   header  := "ILOG" version(1) flags(1) reserved(2)
 *   record  := type(1) length(varuint) payload(length) crc32c(4, little-endian)
 */

const MAGIC = Uint8Array.of(0x49, 0x4c, 0x4f, 0x47);
const FORMAT_VERSION = 1;
const CRC_BYTES = 4;
/** ceil(53 / 7): the longest varuint `ByteReader` accepts. */
const MAX_LENGTH_BYTES = 8;

export const SEGMENT_HEADER_BYTES = 8;
/** A record claiming more than this is damaged, not large. */
export const MAX_RECORD_PAYLOAD_BYTES = 64 * 1024 * 1024;

/** One document update. */
export const RECORD_TYPE_UPDATE = 0x01;
/** File names this snapshot segment replaces, one per line. */
export const RECORD_TYPE_SUPERSEDES = 0x02;
/** Final record of a segment; nothing follows it. */
export const RECORD_TYPE_SEAL = 0x03;
/** Feature ids a reader must understand to use the document. */
export const RECORD_TYPE_REQUIRES = 0x04;

/** Features this reader understands. Format version 1 defines none. */
export const SUPPORTED_FEATURE_IDS: ReadonlySet<number> = new Set<number>();

/**
 * After a damaged record, how far to look for a later valid one, and how many bytes of
 * checksumming to spend on it. The search only decides whether damage is reported as a torn tail
 * or as corruption, so it is bounded rather than exhaustive.
 */
const RESYNC_SCAN_BYTES = 1024 * 1024;
const RESYNC_CHECKSUM_BUDGET_BYTES = 16 * 1024 * 1024;

export interface SegmentRecord {
  readonly type: number;
  /** A view into the bytes given to {@link decodeSegment}, not a copy. */
  readonly payload: Uint8Array;
  /** Where the record starts in the file. */
  readonly offset: number;
}

/**
 * Where a segment stopped being readable.
 *
 * - `torn-tail`: the damaged or incomplete record is the last thing in the file. Normal after a
 *   crash or during a download; decoding resumes from `offset` when the file grows.
 * - `corruption`: a valid record follows the damaged one, the file grew without it becoming
 *   valid, or bytes follow a `SEAL`. The prefix before `offset` is still good.
 */
export interface SegmentProblem {
  readonly kind: 'torn-tail' | 'corruption';
  readonly offset: number;
  /** The file's size when the problem was observed. */
  readonly fileSize: number;
}

/** Everything needed to continue decoding a segment when more of its bytes arrive. */
export interface SegmentDecoderState {
  /** Bytes of the file decoded so far: the end of the last valid record (or of the header). */
  readonly consumedOffset: number;
  readonly isHeaderDecoded: boolean;
  /** A valid `SEAL` was read: the segment is complete. */
  readonly isSealed: boolean;
  /** Every feature id named by a `REQUIRES` record so far. */
  readonly requiredFeatures: readonly number[];
  /**
   * False when the header's version, flags or reserved bytes are not version 1's, or a
   * `REQUIRES` record names a feature outside {@link SUPPORTED_FEATURE_IDS}. The document is
   * then read-only for this reader, and nothing after that point is decoded.
   */
  readonly isSupported: boolean;
  readonly problem: SegmentProblem | null;
}

export interface SegmentDecodeResult {
  /** Valid records found in this call, in file order, of every type including unknown ones. */
  readonly records: SegmentRecord[];
  readonly state: SegmentDecoderState;
}

const INITIAL_STATE: SegmentDecoderState = Object.freeze({
  consumedOffset: 0,
  isHeaderDecoded: false,
  isSealed: false,
  requiredFeatures: Object.freeze([]),
  isSupported: true,
  problem: null,
});

/** The decoder state for a segment of which nothing has been read yet. */
export function createSegmentDecoderState(): SegmentDecoderState {
  return INITIAL_STATE;
}

/** The eight bytes every segment file starts with. */
export function encodeSegmentHeader(): Uint8Array {
  const header = new Uint8Array(SEGMENT_HEADER_BYTES);
  header.set(MAGIC, 0);
  header[MAGIC.length] = FORMAT_VERSION;
  return header;
}

/**
 * Frames one record.
 * @throws RangeError when `type` is not a byte or the payload exceeds
 *   {@link MAX_RECORD_PAYLOAD_BYTES}
 */
export function encodeRecord(type: number, payload: Uint8Array): Uint8Array {
  if (!Number.isInteger(type) || type < 0 || type > 0xff) {
    throw new RangeError(`Record type must be a byte, got ${type}`);
  }
  if (payload.length > MAX_RECORD_PAYLOAD_BYTES) {
    throw new RangeError(`Record payload of ${payload.length} bytes exceeds the format's limit`);
  }
  const writer = new ByteWriter(1 + MAX_LENGTH_BYTES + payload.length + CRC_BYTES);
  writer.writeByte(type);
  writer.writeVaruint(payload.length);
  writer.writeBytes(payload);
  const checksum = crc32c(writer.finish());
  writer.writeByte(checksum & 0xff);
  writer.writeByte((checksum >>> 8) & 0xff);
  writer.writeByte((checksum >>> 16) & 0xff);
  writer.writeByte(checksum >>> 24);
  return writer.finish();
}

/** An `UPDATE` record carrying one document update. */
export function encodeUpdateRecord(update: Uint8Array): Uint8Array {
  return encodeRecord(RECORD_TYPE_UPDATE, update);
}

/** The `SEAL` record that ends a segment. */
export function encodeSealRecord(): Uint8Array {
  return encodeRecord(RECORD_TYPE_SEAL, new Uint8Array(0));
}

/**
 * A `SUPERSEDES` record naming segment files in the snapshot's own directory.
 * @throws RangeError when a name is not a segment file name
 */
export function encodeSupersedesRecord(fileNames: readonly string[]): Uint8Array {
  for (const fileName of fileNames) {
    if (parseSegmentFileName(fileName) === null) {
      throw new RangeError(`Not a segment file name: ${JSON.stringify(fileName)}`);
    }
  }
  return encodeRecord(RECORD_TYPE_SUPERSEDES, new TextEncoder().encode(fileNames.join('\n')));
}

/**
 * The segment file names in a `SUPERSEDES` payload. Lines that are not segment file names are
 * dropped: a snapshot can supersede segments in its own directory and nothing else.
 */
export function decodeSupersedesPayload(payload: Uint8Array): string[] {
  return new TextDecoder()
    .decode(payload)
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => parseSegmentFileName(line) !== null);
}

/** A `REQUIRES` record naming features a reader must understand. */
export function encodeRequiresRecord(featureIds: readonly number[]): Uint8Array {
  const writer = new ByteWriter();
  for (const featureId of featureIds) {
    writer.writeVaruint(featureId);
  }
  return encodeRecord(RECORD_TYPE_REQUIRES, writer.finish());
}

/** The feature ids in a `REQUIRES` payload, or `null` when the payload is malformed. */
export function decodeRequiresPayload(payload: Uint8Array): number[] | null {
  const reader = new ByteReader(payload);
  const featureIds: number[] = [];
  try {
    while (!reader.isAtEnd) {
      featureIds.push(reader.readVaruint());
    }
  } catch (error) {
    if (error instanceof ByteDecodeError) {
      return null;
    }
    throw error;
  }
  return featureIds;
}

type ParsedRecord =
  | {
      readonly status: 'valid';
      readonly type: number;
      readonly payloadStart: number;
      readonly end: number;
    }
  /** The bytes stop before the record does. */
  | { readonly status: 'incomplete' }
  /** All the bytes are there and they are wrong. `claimedEnd` is where the record says it ends. */
  | { readonly status: 'damaged'; readonly claimedEnd: number | null };

function parseRecordAt(bytes: Uint8Array, position: number): ParsedRecord {
  let length = 0;
  let scale = 1;
  let cursor = position + 1;
  for (let lengthBytes = 0; ; lengthBytes += 1) {
    if (lengthBytes === MAX_LENGTH_BYTES) {
      return { status: 'damaged', claimedEnd: null };
    }
    const byte = bytes[cursor];
    if (byte === undefined) {
      return { status: 'incomplete' };
    }
    cursor += 1;
    length += (byte & 0x7f) * scale;
    if ((byte & 0x80) === 0) {
      break;
    }
    scale *= 128;
  }
  if (length > MAX_RECORD_PAYLOAD_BYTES) {
    return { status: 'damaged', claimedEnd: null };
  }
  const payloadStart = cursor;
  const payloadEnd = payloadStart + length;
  const end = payloadEnd + CRC_BYTES;
  if (end > bytes.length) {
    return { status: 'incomplete' };
  }
  const storedChecksum =
    ((bytes[payloadEnd] as number) |
      ((bytes[payloadEnd + 1] as number) << 8) |
      ((bytes[payloadEnd + 2] as number) << 16) |
      ((bytes[payloadEnd + 3] as number) << 24)) >>>
    0;
  if (crc32c(bytes.subarray(position, payloadEnd)) !== storedChecksum) {
    return { status: 'damaged', claimedEnd: end };
  }
  return { status: 'valid', type: bytes[position] as number, payloadStart, end };
}

function isKnownRecordType(type: number | undefined): boolean {
  return type !== undefined && type >= RECORD_TYPE_UPDATE && type <= RECORD_TYPE_REQUIRES;
}

/**
 * Whether a valid record of a known type starts anywhere after a damaged one. Tried first where
 * the damaged record claims to end (right when only its payload is damaged), then byte by byte.
 */
function hasValidRecordAfter(
  bytes: Uint8Array,
  damagedPosition: number,
  claimedEnd: number | null,
): boolean {
  let remainingBudget = RESYNC_CHECKSUM_BUDGET_BYTES;
  const isValidRecordAt = (candidate: number): boolean => {
    if (!isKnownRecordType(bytes[candidate])) {
      return false;
    }
    const parsed = parseRecordAt(bytes, candidate);
    if (parsed.status === 'incomplete') {
      return false;
    }
    remainingBudget -=
      (parsed.status === 'valid' ? parsed.end : (parsed.claimedEnd ?? 0)) - candidate;
    return parsed.status === 'valid';
  };
  if (claimedEnd !== null && claimedEnd < bytes.length && isValidRecordAt(claimedEnd)) {
    return true;
  }
  const scanEnd = Math.min(bytes.length, damagedPosition + 1 + RESYNC_SCAN_BYTES);
  for (
    let candidate = damagedPosition + 1;
    candidate < scanEnd && remainingBudget > 0;
    candidate += 1
  ) {
    if (isValidRecordAt(candidate)) {
      return true;
    }
  }
  return false;
}

type HeaderCheck = 'valid' | 'unsupported' | 'incomplete' | 'damaged';

function checkHeader(bytes: Uint8Array): HeaderCheck {
  for (let index = 0; index < Math.min(MAGIC.length, bytes.length); index += 1) {
    if (bytes[index] !== MAGIC[index]) {
      return 'damaged';
    }
  }
  if (bytes.length < SEGMENT_HEADER_BYTES) {
    return 'incomplete';
  }
  const version = bytes[4] as number;
  if (version === 0) {
    return 'damaged';
  }
  const hasUnknownBits = bytes[5] !== 0 || bytes[6] !== 0 || bytes[7] !== 0;
  return version > FORMAT_VERSION || hasUnknownBits ? 'unsupported' : 'valid';
}

/**
 * Decodes as many records as `bytes` holds, continuing from `state`.
 *
 * `bytes` must be the file's content from `state.consumedOffset` to its current end. Call again
 * with the new tail whenever the file grows; a record that was incomplete is then retried. Never
 * throws on any input: what cannot be read is described by `state.problem`, and every record
 * before it is returned.
 */
export function decodeSegment(bytes: Uint8Array, state: SegmentDecoderState): SegmentDecodeResult {
  const records: SegmentRecord[] = [];
  const fileSize = state.consumedOffset + bytes.length;
  if (!state.isSupported) {
    return { records, state };
  }

  let position = 0;
  let { isHeaderDecoded, isSealed } = state;
  let isSupported: boolean = state.isSupported;
  let requiredFeatures = state.requiredFeatures;
  let problem: SegmentProblem | null = null;
  const problemAt = (kind: SegmentProblem['kind'], relativeOffset: number): SegmentProblem => ({
    kind,
    offset: state.consumedOffset + relativeOffset,
    fileSize,
  });

  if (!isHeaderDecoded && bytes.length > 0) {
    const header = checkHeader(bytes);
    if (header === 'incomplete') {
      problem = problemAt('torn-tail', 0);
    } else if (header === 'damaged') {
      problem = problemAt('corruption', 0);
    } else {
      isHeaderDecoded = true;
      isSupported = header === 'valid';
      position = SEGMENT_HEADER_BYTES;
    }
  }

  while (isHeaderDecoded && isSupported && problem === null && position < bytes.length) {
    if (isSealed) {
      problem = problemAt('corruption', position);
      break;
    }
    const parsed = parseRecordAt(bytes, position);
    if (parsed.status === 'valid') {
      const payload = bytes.subarray(parsed.payloadStart, parsed.end - CRC_BYTES);
      records.push({ type: parsed.type, payload, offset: state.consumedOffset + position });
      position = parsed.end;
      if (parsed.type === RECORD_TYPE_SEAL) {
        isSealed = true;
      } else if (parsed.type === RECORD_TYPE_REQUIRES) {
        const featureIds = decodeRequiresPayload(payload);
        requiredFeatures = [...requiredFeatures, ...(featureIds ?? [])];
        isSupported =
          featureIds !== null &&
          featureIds.every((featureId) => SUPPORTED_FEATURE_IDS.has(featureId));
      }
      continue;
    }
    const claimedEnd = parsed.status === 'damaged' ? parsed.claimedEnd : null;
    const previous = state.problem;
    // The same record was already unreadable when the file was shorter (or was already judged
    // corrupt), and all of its bytes are here now: it is not going to become valid.
    const hasFailedToHeal =
      parsed.status === 'damaged' &&
      previous !== null &&
      previous.offset === state.consumedOffset + position &&
      (previous.kind === 'corruption' || previous.fileSize < fileSize);
    const isCorrupt = hasFailedToHeal || hasValidRecordAfter(bytes, position, claimedEnd);
    problem = problemAt(isCorrupt ? 'corruption' : 'torn-tail', position);
  }

  return {
    records,
    state: {
      consumedOffset: state.consumedOffset + position,
      isHeaderDecoded,
      isSealed,
      requiredFeatures,
      isSupported,
      problem,
    },
  };
}
