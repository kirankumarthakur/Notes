import { describe, expect, it } from 'vitest';
import { concatBytes } from '../file-system/file-system-paths';
import { createSeededRandom } from '../testing/seeded-random';
import { crc32c } from './crc32c';
import type { SegmentDecoderState, SegmentRecord } from './segment-codec';
import {
  createSegmentDecoderState,
  decodeRequiresPayload,
  decodeSegment,
  decodeSupersedesPayload,
  encodeRecord,
  encodeRequiresRecord,
  encodeSealRecord,
  encodeSegmentHeader,
  encodeSupersedesRecord,
  encodeUpdateRecord,
  MAX_RECORD_PAYLOAD_BYTES,
  RECORD_TYPE_REQUIRES,
  RECORD_TYPE_SEAL,
  RECORD_TYPE_SUPERSEDES,
  RECORD_TYPE_UPDATE,
  SEGMENT_HEADER_BYTES,
} from './segment-codec';

const SEGMENT_A = '0123456789abcdef-000001-abcdefgh.ilog';
const SEGMENT_B = '0123456789abcdef-000002-jkmnpqrs.isnap';

const decodeAll = (bytes: Uint8Array) => decodeSegment(bytes, createSegmentDecoderState());

/** Feeds a file to the decoder in pieces, the way a reader sees it grow. */
function decodeInPieces(
  file: Uint8Array,
  sizes: readonly number[],
): { records: SegmentRecord[]; state: SegmentDecoderState } {
  let state = createSegmentDecoderState();
  const records: SegmentRecord[] = [];
  for (const size of [...sizes, file.length]) {
    const result = decodeSegment(file.subarray(state.consumedOffset, size), state);
    // Payloads are views; copy so that they stay comparable.
    records.push(
      ...result.records.map((record) => ({ ...record, payload: record.payload.slice() })),
    );
    state = result.state;
  }
  return { records, state };
}

function flipBits(bytes: Uint8Array, index: number, mask: number): void {
  bytes[index] = (bytes[index] ?? 0) ^ mask;
}

const payloadsOf = (records: readonly SegmentRecord[]): Uint8Array[] =>
  records.map((record) => record.payload.slice());

function buildSegment(payloads: readonly Uint8Array[], isSealed = false): Uint8Array {
  return concatBytes([
    encodeSegmentHeader(),
    ...payloads.map(encodeUpdateRecord),
    ...(isSealed ? [encodeSealRecord()] : []),
  ]);
}

/** The offset at which each record of a segment built by `buildSegment` starts, plus the end. */
function recordBoundaries(payloads: readonly Uint8Array[], isSealed = false): number[] {
  const boundaries = [SEGMENT_HEADER_BYTES];
  for (const payload of payloads) {
    boundaries.push((boundaries.at(-1) as number) + encodeUpdateRecord(payload).length);
  }
  if (isSealed) {
    boundaries.push((boundaries.at(-1) as number) + encodeSealRecord().length);
  }
  return boundaries;
}

describe('encoding', () => {
  it('writes the 8-byte header of format version 1', () => {
    expect(encodeSegmentHeader()).toEqual(Uint8Array.of(0x49, 0x4c, 0x4f, 0x47, 1, 0, 0, 0));
  });

  it('frames a record as type, varuint length, payload and little-endian CRC-32C', () => {
    const payload = Uint8Array.of(0xaa, 0xbb, 0xcc);
    const record = encodeUpdateRecord(payload);
    const checksum = crc32c(Uint8Array.of(0x01, 0x03, 0xaa, 0xbb, 0xcc));
    expect(record).toEqual(
      Uint8Array.of(
        0x01,
        0x03,
        0xaa,
        0xbb,
        0xcc,
        checksum & 0xff,
        (checksum >>> 8) & 0xff,
        (checksum >>> 16) & 0xff,
        checksum >>> 24,
      ),
    );
  });

  it('uses a multi-byte varuint for longer payloads', () => {
    const record = encodeUpdateRecord(new Uint8Array(300));
    expect([...record.subarray(0, 3)]).toEqual([0x01, 0xac, 0x02]);
    expect(record).toHaveLength(1 + 2 + 300 + 4);
  });

  it('encodes SEAL as an empty record', () => {
    expect(encodeSealRecord()).toHaveLength(6);
    expect(encodeSealRecord()[0]).toBe(RECORD_TYPE_SEAL);
  });

  it('rejects a type that is not a byte and an oversized payload', () => {
    expect(() => encodeRecord(256, new Uint8Array(0))).toThrow(RangeError);
    expect(() => encodeRecord(-1, new Uint8Array(0))).toThrow(RangeError);
    expect(() => encodeRecord(1.5, new Uint8Array(0))).toThrow(RangeError);
    const oversized = { length: MAX_RECORD_PAYLOAD_BYTES + 1 } as Uint8Array;
    expect(() => encodeRecord(RECORD_TYPE_UPDATE, oversized)).toThrow(RangeError);
  });

  it('round-trips SUPERSEDES file names and refuses anything that is not a segment name', () => {
    const record = encodeSupersedesRecord([SEGMENT_A, SEGMENT_B]);
    const decoded = decodeAll(concatBytes([encodeSegmentHeader(), record]));
    expect(decoded.records[0]?.type).toBe(RECORD_TYPE_SUPERSEDES);
    expect(decodeSupersedesPayload(decoded.records[0]?.payload ?? new Uint8Array(0))).toEqual([
      SEGMENT_A,
      SEGMENT_B,
    ]);
    expect(() => encodeSupersedesRecord(['../inkleaf.json'])).toThrow(RangeError);
  });

  it('drops lines of a SUPERSEDES payload that are not segment file names', () => {
    const text = [SEGMENT_A, '', '../../inkleaf.json', `pages/x/${SEGMENT_B}`, ` ${SEGMENT_B}\r`];
    const payload = new TextEncoder().encode(text.join('\n'));
    expect(decodeSupersedesPayload(payload)).toEqual([SEGMENT_A, SEGMENT_B]);
    expect(decodeSupersedesPayload(Uint8Array.of(0xff, 0xfe, 0x0a, 0xc0))).toEqual([]);
    expect(decodeSupersedesPayload(new Uint8Array(0))).toEqual([]);
  });

  it('round-trips REQUIRES feature ids and reports a malformed payload as null', () => {
    const record = encodeRequiresRecord([1, 300, 70_000]);
    const decoded = decodeAll(concatBytes([encodeSegmentHeader(), record]));
    expect(decodeRequiresPayload(decoded.records[0]?.payload ?? new Uint8Array(0))).toEqual([
      1, 300, 70_000,
    ]);
    expect(decodeRequiresPayload(Uint8Array.of(0x80))).toBeNull();
    expect(decodeRequiresPayload(new Uint8Array(0))).toEqual([]);
  });
});

describe('decodeSegment', () => {
  const payloads = [
    Uint8Array.of(1, 2, 3),
    new Uint8Array(0),
    Uint8Array.from({ length: 300 }, (_, index) => index % 256),
    Uint8Array.of(9),
  ];

  it('treats no bytes at all as an empty, healthy segment', () => {
    const { records, state } = decodeAll(new Uint8Array(0));
    expect(records).toEqual([]);
    expect(state).toEqual(createSegmentDecoderState());
  });

  it('decodes a header with no records', () => {
    const { records, state } = decodeAll(encodeSegmentHeader());
    expect(records).toEqual([]);
    expect(state).toMatchObject({
      consumedOffset: 8,
      isHeaderDecoded: true,
      isSealed: false,
      isSupported: true,
      problem: null,
    });
  });

  it('decodes every record with its offset and reports the SEAL', () => {
    const segment = buildSegment(payloads, true);
    const { records, state } = decodeAll(segment);
    expect(payloadsOf(records.slice(0, -1))).toEqual(payloads);
    expect(records.map((record) => record.offset)).toEqual(
      recordBoundaries(payloads, true).slice(0, -1),
    );
    expect(records.at(-1)?.type).toBe(RECORD_TYPE_SEAL);
    expect(state).toMatchObject({ consumedOffset: segment.length, isSealed: true, problem: null });
  });

  it('resumes from any split point with the same result as decoding at once', () => {
    const segment = buildSegment(payloads, true);
    const whole = decodeAll(segment);
    for (let split = 0; split <= segment.length; split += 1) {
      const pieces = decodeInPieces(segment, [split]);
      expect(payloadsOf(pieces.records)).toEqual(payloadsOf(whole.records));
      expect(pieces.state).toEqual(whole.state);
    }
  });

  it('reports a torn tail at every truncation that is not a record boundary', () => {
    const segment = buildSegment(payloads);
    const boundaries = recordBoundaries(payloads);
    for (let length = 1; length < segment.length; length += 1) {
      const { records, state } = decodeAll(segment.subarray(0, length));
      const completeRecords = boundaries.filter((boundary) => boundary <= length).length - 1;
      const lastBoundary = Math.max(0, ...boundaries.filter((boundary) => boundary <= length));
      expect(payloadsOf(records)).toEqual(payloads.slice(0, Math.max(0, completeRecords)));
      expect(state.consumedOffset).toBe(lastBoundary);
      if (boundaries.includes(length)) {
        expect(state.problem).toBeNull();
      } else {
        expect(state.problem).toEqual({
          kind: 'torn-tail',
          offset: lastBoundary,
          fileSize: length,
        });
      }
    }
  });

  it('keeps calling an incomplete record a torn tail while the file is still arriving', () => {
    const segment = buildSegment([new Uint8Array(5000).fill(7)]);
    const { records, state } = decodeInPieces(segment, [100, 1000, 2000, 4000, 5010]);
    expect(records).toHaveLength(1);
    expect(state.problem).toBeNull();

    let partial = createSegmentDecoderState();
    for (const size of [100, 1000, 4000]) {
      partial = decodeSegment(segment.subarray(partial.consumedOffset, size), partial).state;
      expect(partial.problem).toEqual({ kind: 'torn-tail', offset: 8, fileSize: size });
    }
  });

  it('reports corruption when a damaged record is followed by a valid one', () => {
    const segment = buildSegment(payloads);
    const boundaries = recordBoundaries(payloads);
    // Damage the payload of the third record; the fourth is intact.
    flipBits(segment, (boundaries[2] as number) + 10, 0x01);
    const { records, state } = decodeAll(segment);
    expect(payloadsOf(records)).toEqual(payloads.slice(0, 2));
    expect(state.problem).toEqual({
      kind: 'corruption',
      offset: boundaries[2],
      fileSize: segment.length,
    });
    expect(state.consumedOffset).toBe(boundaries[2]);
  });

  it('reports corruption when damage to a length field hides the rest of the file', () => {
    const segment = buildSegment(payloads);
    const boundaries = recordBoundaries(payloads);
    // The first record now claims to be far longer than the file.
    segment[(boundaries[0] as number) + 1] = 0xff;
    segment[(boundaries[0] as number) + 2] = 0x7f;
    const { records, state } = decodeAll(segment);
    expect(records).toEqual([]);
    expect(state.problem?.kind).toBe('corruption');
    expect(state.problem?.offset).toBe(boundaries[0]);
  });

  it('calls a damaged final record a torn tail, then corruption once the file grows past it', () => {
    const segment = buildSegment(payloads);
    const boundaries = recordBoundaries(payloads);
    flipBits(segment, segment.length - 1, 0xff);
    const first = decodeAll(segment);
    expect(payloadsOf(first.records)).toEqual(payloads.slice(0, 3));
    expect(first.state.problem).toEqual({
      kind: 'torn-tail',
      offset: boundaries[3],
      fileSize: segment.length,
    });

    // Decoding the same bytes again changes nothing.
    const again = decodeSegment(segment.subarray(first.state.consumedOffset), first.state);
    expect(again.state).toEqual(first.state);

    const grown = concatBytes([segment, Uint8Array.of(0, 0, 0)]);
    const second = decodeSegment(grown.subarray(first.state.consumedOffset), first.state);
    expect(second.records).toEqual([]);
    expect(second.state.problem).toEqual({
      kind: 'corruption',
      offset: boundaries[3],
      fileSize: grown.length,
    });

    // Corruption stays reported for as long as the record stays unreadable.
    const third = decodeSegment(grown.subarray(second.state.consumedOffset), second.state);
    expect(third.state.problem?.kind).toBe('corruption');
  });

  it('recovers when a torn record is completed by later bytes', () => {
    const segment = buildSegment(payloads);
    const torn = segment.subarray(0, segment.length - 3);
    const first = decodeAll(torn);
    expect(first.state.problem?.kind).toBe('torn-tail');
    const second = decodeSegment(segment.subarray(first.state.consumedOffset), first.state);
    expect(payloadsOf(second.records)).toEqual(payloads.slice(3));
    expect(second.state.problem).toBeNull();
  });

  it('ends the readable prefix at an implausible length', () => {
    const giant = Uint8Array.of(RECORD_TYPE_UPDATE, 0x81, 0x80, 0x80, 0x20, 1, 2, 3);
    const segment = concatBytes([buildSegment(payloads.slice(0, 1)), giant]);
    const { records, state } = decodeAll(segment);
    expect(records).toHaveLength(1);
    expect(state.problem).toMatchObject({
      kind: 'torn-tail',
      offset: segment.length - giant.length,
    });

    const endless = new Uint8Array(12).fill(0xff);
    endless[0] = RECORD_TYPE_UPDATE;
    expect(decodeAll(concatBytes([encodeSegmentHeader(), endless])).state.problem).toMatchObject({
      kind: 'torn-tail',
      offset: 8,
    });
  });

  it('treats a zero-filled tail as a torn tail', () => {
    const segment = concatBytes([buildSegment(payloads), new Uint8Array(4096)]);
    const { records, state } = decodeAll(segment);
    expect(payloadsOf(records)).toEqual(payloads);
    expect(state.problem).toMatchObject({
      kind: 'torn-tail',
      offset: buildSegment(payloads).length,
    });
  });

  it('reports bytes after a SEAL as corruption and decodes none of them', () => {
    const sealed = buildSegment(payloads, true);
    const segment = concatBytes([sealed, encodeUpdateRecord(Uint8Array.of(5))]);
    const { records, state } = decodeAll(segment);
    expect(records).toHaveLength(payloads.length + 1);
    expect(state.isSealed).toBe(true);
    expect(state.problem).toEqual({
      kind: 'corruption',
      offset: sealed.length,
      fileSize: segment.length,
    });

    const sealedState = decodeAll(sealed).state;
    const later = decodeSegment(encodeUpdateRecord(Uint8Array.of(5)), sealedState);
    expect(later.records).toEqual([]);
    expect(later.state.problem?.kind).toBe('corruption');
  });

  it('skips a record of unknown type by its length but still verifies its CRC', () => {
    const unknown = encodeRecord(0x7e, Uint8Array.of(4, 5, 6));
    const segment = concatBytes([
      encodeSegmentHeader(),
      encodeUpdateRecord(Uint8Array.of(1)),
      unknown,
      encodeUpdateRecord(Uint8Array.of(2)),
    ]);
    const { records, state } = decodeAll(segment);
    expect(records.map((record) => record.type)).toEqual([
      RECORD_TYPE_UPDATE,
      0x7e,
      RECORD_TYPE_UPDATE,
    ]);
    expect(state.problem).toBeNull();

    flipBits(segment, 8 + encodeUpdateRecord(Uint8Array.of(1)).length + 3, 0x10);
    const damaged = decodeAll(segment);
    expect(damaged.records).toHaveLength(1);
    expect(damaged.state.problem?.kind).toBe('corruption');
  });

  it('reports a wrong magic number as corruption at offset 0', () => {
    const segment = buildSegment(payloads);
    segment[0] = 0x58;
    const { records, state } = decodeAll(segment);
    expect(records).toEqual([]);
    expect(state).toMatchObject({ consumedOffset: 0, isHeaderDecoded: false });
    expect(state.problem).toEqual({ kind: 'corruption', offset: 0, fileSize: segment.length });
    expect(decodeAll(Uint8Array.of(0x49, 0x4c, 0x58)).state.problem?.kind).toBe('corruption');
    expect(decodeAll(Uint8Array.of(0x49, 0x4c, 0x4f)).state.problem?.kind).toBe('torn-tail');
  });

  it.each([
    ['a newer version', 4, 2],
    ['non-zero flags', 5, 1],
    ['non-zero reserved bytes', 7, 0x80],
  ])('marks a header with %s unsupported and decodes nothing from it', (_name, index, value) => {
    const segment = buildSegment(payloads, true);
    segment[index] = value;
    const { records, state } = decodeAll(segment);
    expect(records).toEqual([]);
    expect(state).toMatchObject({ isSupported: false, isHeaderDecoded: true, problem: null });
    const later = decodeSegment(segment.subarray(state.consumedOffset), state);
    expect(later.records).toEqual([]);
    expect(later.state).toEqual(state);
  });

  it('reports version 0 as corruption', () => {
    const segment = buildSegment(payloads);
    segment[4] = 0;
    expect(decodeAll(segment).state.problem?.kind).toBe('corruption');
  });

  it('marks a segment that REQUIRES an unknown feature unsupported and stops there', () => {
    const segment = concatBytes([
      encodeSegmentHeader(),
      encodeRequiresRecord([7, 300]),
      encodeUpdateRecord(Uint8Array.of(1)),
    ]);
    const { records, state } = decodeAll(segment);
    expect(records.map((record) => record.type)).toEqual([RECORD_TYPE_REQUIRES]);
    expect(state).toMatchObject({ isSupported: false, requiredFeatures: [7, 300], problem: null });
  });

  it('marks a segment whose REQUIRES payload is malformed unsupported', () => {
    const segment = concatBytes([
      encodeSegmentHeader(),
      encodeRecord(RECORD_TYPE_REQUIRES, Uint8Array.of(0x80)),
    ]);
    expect(decodeAll(segment).state.isSupported).toBe(false);
  });

  it('never throws and never invents a record, whatever single byte is damaged', () => {
    const random = createSeededRandom(20261213);
    for (let round = 0; round < 300; round += 1) {
      const originals = Array.from({ length: 1 + random.integer(6) }, () =>
        random.bytes(random.integer(40)),
      );
      const isSealed = random.chance(0.5);
      const segment = buildSegment(originals, isSealed);
      const boundaries = recordBoundaries(originals, isSealed);
      const damagedIndex = random.integer(segment.length);
      flipBits(segment, damagedIndex, 1 << random.integer(8));

      const { records, state } = decodeAll(segment);
      const intactRecords = boundaries.filter((boundary) => boundary <= damagedIndex).length - 1;
      if (damagedIndex < SEGMENT_HEADER_BYTES) {
        expect(records, `round ${round}`).toEqual([]);
        continue;
      }
      const updates = records.filter((record) => record.type === RECORD_TYPE_UPDATE);
      expect(payloadsOf(updates), `round ${round}`).toEqual(
        originals.slice(0, Math.min(intactRecords, originals.length)),
      );
      expect(state.problem, `round ${round}`).not.toBeNull();
      expect(state.problem?.offset, `round ${round}`).toBe(boundaries[intactRecords]);
      const isLastRecord = intactRecords === boundaries.length - 2;
      expect(state.problem?.kind, `round ${round}`).toBe(isLastRecord ? 'torn-tail' : 'corruption');
    }
  });

  it('never throws on arbitrary bytes, decoded whole or in arbitrary pieces', () => {
    const random = createSeededRandom(7);
    for (let round = 0; round < 500; round += 1) {
      const garbage = random.bytes(random.integer(200));
      if (random.chance(0.7)) {
        garbage.set(encodeSegmentHeader().subarray(0, Math.min(8, garbage.length)));
      }
      const sizes = Array.from({ length: random.integer(4) }, () =>
        random.integer(garbage.length + 1),
      );
      sizes.sort((left, right) => left - right);
      const { records, state } = decodeInPieces(garbage, sizes);
      expect(state.consumedOffset).toBeLessThanOrEqual(garbage.length);
      for (const record of records) {
        expect(record.offset).toBeGreaterThanOrEqual(SEGMENT_HEADER_BYTES);
      }
    }
  });

  it('gives the same records however a valid file is cut into pieces', () => {
    const random = createSeededRandom(99);
    for (let round = 0; round < 100; round += 1) {
      const originals = Array.from({ length: random.integer(12) }, () =>
        random.bytes(random.integer(400)),
      );
      const segment = buildSegment(originals, random.chance(0.5));
      const sizes = Array.from({ length: random.integer(8) }, () =>
        random.integer(segment.length + 1),
      );
      sizes.sort((left, right) => left - right);
      const pieces = decodeInPieces(segment, sizes);
      const whole = decodeAll(segment);
      expect(payloadsOf(pieces.records), `round ${round}`).toEqual(payloadsOf(whole.records));
      expect(pieces.state, `round ${round}`).toEqual(whole.state);
      expect(pieces.state.problem).toBeNull();
    }
  });
});
