import { describe, expect, it } from 'vitest';
import { createSeededRandom } from '../testing/seeded-random';
import type { SeededRandom } from '../testing/seeded-random';
import { ByteWriter } from '../varint';
import type { StrokeSamples } from './stroke';
import {
  MAX_COORDINATE,
  POSITION_QUANTUM,
  PRESSURE_LEVELS,
  SAMPLE_CHANNEL,
  SAMPLE_ENCODING_VERSION,
} from './stroke';
import { decodeStrokeSamples, encodeStrokeSamples } from './stroke-codec';
import { strokeSamplesFromPoints } from './stroke-samples';

const POSITION_TOLERANCE = 0.5 / POSITION_QUANTUM + 1e-6;
const PRESSURE_TOLERANCE = 0.5 / PRESSURE_LEVELS + 1e-6;

function randomSamples(random: SeededRandom): StrokeSamples {
  const count = 1 + random.integer(200);
  const hasPressure = random.chance(0.6);
  const hasTime = random.chance(0.6);
  const hasTilt = random.chance(0.4);
  // Small coordinates, where a 32-bit float is far finer than the quantum.
  let x = random.between(-2000, 2000);
  let y = random.between(-2000, 2000);
  let timeMs = 0;
  const points = [];
  for (let index = 0; index < count; index += 1) {
    x += random.between(-6, 6);
    y += random.between(-6, 6);
    points.push({
      x,
      y,
      ...(hasPressure ? { pressure: random.next() } : {}),
      ...(hasTime ? { timeMs } : {}),
      ...(hasTilt
        ? { tiltXDegrees: random.integer(181) - 90, tiltYDegrees: random.integer(181) - 90 }
        : {}),
    });
    timeMs += random.integer(20);
  }
  return strokeSamplesFromPoints(points);
}

function decodeOrFail(bytes: Uint8Array): StrokeSamples {
  const decoded = decodeStrokeSamples(bytes);
  if (decoded === null) {
    throw new Error('Expected the samples to decode');
  }
  return decoded;
}

/** Hand-assembles an encoding so that tests can produce what this writer never would. */
function assemble(
  count: number,
  channels: readonly { id: number; data: Uint8Array }[],
  header: { version?: number; quantum?: number } = {},
): Uint8Array {
  const writer = new ByteWriter();
  writer.writeByte(header.version ?? SAMPLE_ENCODING_VERSION);
  writer.writeVaruint(count);
  writer.writeByte(header.quantum ?? POSITION_QUANTUM);
  for (const channel of channels) {
    writer.writeByte(channel.id);
    writer.writeVaruint(channel.data.length);
    writer.writeBytes(channel.data);
  }
  return writer.finish();
}

function varsints(values: readonly number[]): Uint8Array {
  const writer = new ByteWriter();
  for (const value of values) {
    writer.writeVarsint(value);
  }
  return writer.finish();
}

function varuints(values: readonly number[]): Uint8Array {
  const writer = new ByteWriter();
  for (const value of values) {
    writer.writeVaruint(value);
  }
  return writer.finish();
}

describe('encodeStrokeSamples', () => {
  it('writes the layout of format §4.3 byte for byte', () => {
    const samples = strokeSamplesFromPoints([
      { x: 1, y: -1, pressure: 1, timeMs: 0, tiltXDegrees: 10, tiltYDegrees: -10 },
      { x: 1.5, y: 0, pressure: 0, timeMs: 7, tiltXDegrees: 11, tiltYDegrees: -10 },
    ]);
    expect(Array.from(encodeStrokeSamples(samples))).toEqual([
      // version, count, quantum
      0x01, 0x02, 0x20,
      // POSITION: zig-zag deltas 32, -32, 16, 32
      0x01, 0x04, 0x40, 0x3f, 0x20, 0x40,
      // PRESSURE: 1023, -1023
      0x02, 0x04, 0xfe, 0x0f, 0xfd, 0x0f,
      // TIME: 0, 7
      0x03, 0x02, 0x00, 0x07,
      // TILT: 10, -10, 1, 0
      0x04, 0x04, 0x14, 0x13, 0x02, 0x00,
    ]);
  });

  it('omits the channels a stroke does not have', () => {
    const bytes = encodeStrokeSamples(strokeSamplesFromPoints([{ x: 0, y: 0 }]));
    expect(Array.from(bytes)).toEqual([0x01, 0x01, 0x20, 0x01, 0x02, 0x00, 0x00]);
    const decoded = decodeOrFail(bytes);
    expect(decoded.pressures).toBeNull();
    expect(decoded.timesMs).toBeNull();
    expect(decoded.tiltsDegrees).toBeNull();
  });

  it('stores times relative to the first sample', () => {
    const samples: StrokeSamples = {
      count: 3,
      positions: new Float32Array(6),
      pressures: null,
      timesMs: new Uint32Array([100, 104, 112]),
      tiltsDegrees: null,
    };
    expect(Array.from(decodeOrFail(encodeStrokeSamples(samples)).timesMs ?? [])).toEqual([
      0, 4, 12,
    ]);
  });

  it('rejects samples that are not a stroke', () => {
    const empty: StrokeSamples = {
      count: 0,
      positions: new Float32Array(0),
      pressures: null,
      timesMs: null,
      tiltsDegrees: null,
    };
    expect(() => encodeStrokeSamples(empty)).toThrow(RangeError);
    expect(() => encodeStrokeSamples({ ...empty, count: 2 })).toThrow(RangeError);
    expect(() =>
      encodeStrokeSamples({
        ...empty,
        count: 1,
        positions: new Float32Array(2),
        pressures: new Float32Array(3),
      }),
    ).toThrow(RangeError);
    expect(() =>
      encodeStrokeSamples({ ...empty, count: 1, positions: new Float32Array([Number.NaN, 0]) }),
    ).toThrow(RangeError);
    expect(() =>
      encodeStrokeSamples({
        ...empty,
        count: 1,
        positions: new Float32Array([0, MAX_COORDINATE + 1]),
      }),
    ).toThrow(RangeError);
  });
});

describe('stroke sample round trip', () => {
  it('reproduces random strokes within the quantisation error', () => {
    const random = createSeededRandom(0xc0dec);
    for (let round = 0; round < 200; round += 1) {
      const samples = randomSamples(random);
      const decoded = decodeOrFail(encodeStrokeSamples(samples));

      expect(decoded.count).toBe(samples.count);
      for (let index = 0; index < samples.count * 2; index += 1) {
        const difference = Math.abs(
          (decoded.positions[index] ?? 0) - (samples.positions[index] ?? 0),
        );
        expect(difference).toBeLessThanOrEqual(POSITION_TOLERANCE);
      }
      expect(decoded.pressures === null).toBe(samples.pressures === null);
      samples.pressures?.forEach((pressure, index) => {
        expect(Math.abs((decoded.pressures?.[index] ?? 0) - pressure)).toBeLessThanOrEqual(
          PRESSURE_TOLERANCE,
        );
      });
      expect(decoded.timesMs).toEqual(samples.timesMs);
      expect(decoded.tiltsDegrees).toEqual(samples.tiltsDegrees);
    }
  });

  it('is exact from the second round on, across the whole coordinate range', () => {
    const random = createSeededRandom(0xfeed);
    for (let round = 0; round < 50; round += 1) {
      const points = [];
      for (let index = 0; index < 20; index += 1) {
        points.push({
          x: random.between(-MAX_COORDINATE, MAX_COORDINATE),
          y: random.between(-MAX_COORDINATE, MAX_COORDINATE),
          pressure: random.next(),
        });
      }
      const once = encodeStrokeSamples(strokeSamplesFromPoints(points));
      const twice = encodeStrokeSamples(decodeOrFail(once));
      expect(twice).toEqual(once);
    }
  });
});

describe('decodeStrokeSamples', () => {
  const position = { id: SAMPLE_CHANNEL.POSITION, data: varsints([32, 64, 32, 0]) };

  it('skips channels it does not know and still reads the stroke', () => {
    const bytes = assemble(2, [
      { id: 9, data: new Uint8Array([1, 2, 3, 4, 5]) },
      position,
      { id: 15, data: new Uint8Array(0) },
    ]);
    const decoded = decodeOrFail(bytes);
    expect(Array.from(decoded.positions)).toEqual([1, 2, 2, 2]);
  });

  it('honours the quantum stored in the bytes', () => {
    const decoded = decodeOrFail(assemble(2, [position], { quantum: 64 }));
    expect(Array.from(decoded.positions)).toEqual([0.5, 1, 1, 1]);
  });

  it('clamps out-of-range pressure, tilt and time instead of rejecting the stroke', () => {
    const decoded = decodeOrFail(
      assemble(2, [
        position,
        { id: SAMPLE_CHANNEL.PRESSURE, data: varsints([5000, -9000]) },
        { id: SAMPLE_CHANNEL.TILT, data: varsints([200, -200, 0, 0]) },
        { id: SAMPLE_CHANNEL.TIME, data: varuints([0xffff_fff0, 1000]) },
      ]),
    );
    expect(Array.from(decoded.pressures ?? [])).toEqual([1, 0]);
    expect(Array.from(decoded.tiltsDegrees ?? [])).toEqual([90, -90, 90, -90]);
    expect(Array.from(decoded.timesMs ?? [])).toEqual([0xffff_fff0, 0xffff_ffff]);
  });

  it('returns null for malformed bytes', () => {
    const malformed: Record<string, Uint8Array> = {
      empty: new Uint8Array(0),
      'version only': new Uint8Array([1]),
      'unknown version': assemble(2, [position], { version: 2 }),
      'zero quantum': assemble(2, [position], { quantum: 0 }),
      'no samples': assemble(0, []),
      'no position channel': assemble(2, [
        { id: SAMPLE_CHANNEL.PRESSURE, data: varsints([1, 1, 1, 1]) },
      ]),
      'position channel too short': assemble(2, [
        { id: SAMPLE_CHANNEL.POSITION, data: varsints([1, 2, 3]) },
        { id: 9, data: new Uint8Array(4) },
      ]),
      'position channel too long': assemble(2, [
        { id: SAMPLE_CHANNEL.POSITION, data: varsints([1, 2, 3, 4, 5]) },
      ]),
      'pressure channel too short': assemble(2, [
        position,
        { id: SAMPLE_CHANNEL.PRESSURE, data: varsints([1]) },
      ]),
      'channel twice': assemble(2, [position, position]),
      'channel longer than the bytes': new Uint8Array([1, 1, 32, 1, 40, 0, 0]),
      'huge count': new Uint8Array([1, 0xff, 0xff, 0xff, 0xff, 0x0f, 32, 1, 2, 0, 0]),
      'unterminated varint': new Uint8Array([1, 2, 32, 1, 4, 0x80, 0x80, 0x80, 0x80]),
    };
    for (const [name, bytes] of Object.entries(malformed)) {
      expect(decodeStrokeSamples(bytes), name).toBeNull();
    }
  });

  it('never throws, whatever the bytes', () => {
    const random = createSeededRandom(0xbad);
    const valid = encodeStrokeSamples(
      strokeSamplesFromPoints([
        { x: 1, y: 2, pressure: 0.5, timeMs: 0 },
        { x: 3, y: 4, pressure: 0.6, timeMs: 8 },
        { x: 5, y: 6, pressure: 0.7, timeMs: 16 },
      ]),
    );
    for (let round = 0; round < 5000; round += 1) {
      let bytes: Uint8Array;
      if (random.chance(0.5)) {
        // A valid encoding with a few bytes flipped, or cut short.
        bytes = valid.slice(0, random.chance(0.3) ? random.integer(valid.length) : valid.length);
        for (let flips = random.integer(4); flips > 0 && bytes.length > 0; flips -= 1) {
          bytes[random.integer(bytes.length)] = random.integer(256);
        }
      } else {
        bytes = new Uint8Array(random.integer(40));
        for (let index = 0; index < bytes.length; index += 1) {
          bytes[index] = random.chance(0.3) ? random.integer(6) : random.integer(256);
        }
      }
      const decoded = decodeStrokeSamples(bytes);
      if (decoded !== null) {
        expect(decoded.count).toBeGreaterThanOrEqual(1);
        expect(decoded.positions.length).toBe(decoded.count * 2);
        expect(decoded.positions.every((value) => Number.isFinite(value))).toBe(true);
      }
    }
  });
});
