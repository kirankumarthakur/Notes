import { describe, expect, it } from 'vitest';
import { ByteDecodeError, ByteReader, ByteWriter } from './varint';

describe('varint coding', () => {
  it('round-trips unsigned values across byte-length boundaries', () => {
    const values = [0, 1, 127, 128, 16_383, 16_384, 2 ** 32 - 1, 2 ** 32, Number.MAX_SAFE_INTEGER];
    const writer = new ByteWriter(1);
    for (const value of values) {
      writer.writeVaruint(value);
    }
    const reader = new ByteReader(writer.finish());
    expect(values.map(() => reader.readVaruint())).toEqual(values);
    expect(reader.isAtEnd).toBe(true);
  });

  it('round-trips signed values, small magnitudes in one byte', () => {
    const values = [0, -1, 1, -64, 63, 64, -65, 2 ** 40, -(2 ** 40)];
    const writer = new ByteWriter();
    for (const value of values) {
      writer.writeVarsint(value);
    }
    const reader = new ByteReader(writer.finish());
    expect(values.map(() => reader.readVarsint())).toEqual(values);

    const single = new ByteWriter();
    single.writeVarsint(-64);
    expect(single.byteLength).toBe(1);
  });

  it('rejects values it cannot represent', () => {
    const writer = new ByteWriter();
    expect(() => writer.writeVaruint(-1)).toThrow(RangeError);
    expect(() => writer.writeVaruint(1.5)).toThrow(RangeError);
    expect(() => writer.writeVarsint(Number.NaN)).toThrow(RangeError);
  });

  it('throws instead of returning a partial value when data is truncated', () => {
    const writer = new ByteWriter();
    writer.writeVaruint(300);
    const truncated = writer.finish().subarray(0, 1);
    expect(() => new ByteReader(truncated).readVaruint()).toThrow(ByteDecodeError);
    expect(() => new ByteReader(new Uint8Array(2)).readBytes(3)).toThrow(ByteDecodeError);
  });

  it('rejects an over-long varuint rather than overflowing', () => {
    const endless = new Uint8Array(12).fill(0xff);
    expect(() => new ByteReader(endless).readVaruint()).toThrow(ByteDecodeError);
  });

  it('reads byte runs as views and tracks its offset', () => {
    const writer = new ByteWriter();
    writer.writeByte(7);
    writer.writeBytes(new Uint8Array([1, 2, 3]));
    const reader = new ByteReader(writer.finish());
    expect(reader.readByte()).toBe(7);
    expect(Array.from(reader.readBytes(3))).toEqual([1, 2, 3]);
    expect(reader.offset).toBe(4);
    expect(reader.remainingBytes).toBe(0);
  });
});
