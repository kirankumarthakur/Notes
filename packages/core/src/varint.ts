/**
 * Variable-length integer coding used by the stroke sample encoding and the segment format:
 * unsigned LEB128 (`varuint`) and zig-zag LEB128 (`varsint`).
 *
 * Values are limited to JavaScript's safe-integer range. Arithmetic rather than bitwise operators
 * is used throughout, because bitwise operators truncate to 32 bits.
 */

const CONTINUATION_BIT = 0x80;
const PAYLOAD_MASK = 0x7f;
const PAYLOAD_RADIX = 128;
/** ceil(53 / 7): no safe integer needs more bytes than this. */
const MAX_VARUINT_BYTES = 8;

/** Grows as needed; `finish()` returns exactly the bytes written. */
export class ByteWriter {
  private buffer: Uint8Array;
  private length = 0;

  constructor(initialCapacity = 64) {
    this.buffer = new Uint8Array(Math.max(1, initialCapacity));
  }

  get byteLength(): number {
    return this.length;
  }

  writeByte(value: number): void {
    this.ensureCapacity(1);
    this.buffer[this.length] = value;
    this.length += 1;
  }

  writeBytes(bytes: Uint8Array): void {
    this.ensureCapacity(bytes.length);
    this.buffer.set(bytes, this.length);
    this.length += bytes.length;
  }

  /** @throws RangeError unless `value` is a non-negative safe integer. */
  writeVaruint(value: number): void {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`varuint must be a non-negative safe integer, got ${value}`);
    }
    let remaining = value;
    while (remaining >= PAYLOAD_RADIX) {
      this.writeByte((remaining % PAYLOAD_RADIX) + CONTINUATION_BIT);
      remaining = Math.floor(remaining / PAYLOAD_RADIX);
    }
    this.writeByte(remaining);
  }

  /** @throws RangeError unless `value` is a safe integer whose zig-zag form is also safe. */
  writeVarsint(value: number): void {
    if (!Number.isSafeInteger(value)) {
      throw new RangeError(`varsint must be a safe integer, got ${value}`);
    }
    this.writeVaruint(value < 0 ? -2 * value - 1 : 2 * value);
  }

  finish(): Uint8Array {
    return this.buffer.slice(0, this.length);
  }

  private ensureCapacity(additionalBytes: number): void {
    const required = this.length + additionalBytes;
    if (required <= this.buffer.length) {
      return;
    }
    const grown = new Uint8Array(Math.max(required, this.buffer.length * 2));
    grown.set(this.buffer.subarray(0, this.length));
    this.buffer = grown;
  }
}

/** Thrown when bytes end before a value does, or a value is malformed. Never a partial read. */
export class ByteDecodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ByteDecodeError';
  }
}

/** Reads sequentially from a byte array. Every read either succeeds or throws `ByteDecodeError`. */
export class ByteReader {
  private position: number;

  constructor(
    private readonly bytes: Uint8Array,
    startOffset = 0,
  ) {
    this.position = startOffset;
  }

  get offset(): number {
    return this.position;
  }

  get remainingBytes(): number {
    return this.bytes.length - this.position;
  }

  get isAtEnd(): boolean {
    return this.position >= this.bytes.length;
  }

  readByte(): number {
    const value = this.bytes[this.position];
    if (value === undefined) {
      throw new ByteDecodeError('Unexpected end of data');
    }
    this.position += 1;
    return value;
  }

  /** A view (not a copy) of the next `length` bytes. */
  readBytes(length: number): Uint8Array {
    if (!Number.isSafeInteger(length) || length < 0 || length > this.remainingBytes) {
      throw new ByteDecodeError('Unexpected end of data');
    }
    const view = this.bytes.subarray(this.position, this.position + length);
    this.position += length;
    return view;
  }

  readVaruint(): number {
    let value = 0;
    let scale = 1;
    for (let byteCount = 0; byteCount < MAX_VARUINT_BYTES; byteCount += 1) {
      const byte = this.readByte();
      value += (byte & PAYLOAD_MASK) * scale;
      if ((byte & CONTINUATION_BIT) === 0) {
        if (!Number.isSafeInteger(value)) {
          break;
        }
        return value;
      }
      scale *= PAYLOAD_RADIX;
    }
    throw new ByteDecodeError('varuint is too long or exceeds the safe-integer range');
  }

  readVarsint(): number {
    const encoded = this.readVaruint();
    return encoded % 2 === 0 ? encoded / 2 : -(encoded + 1) / 2;
  }
}
