import { ByteDecodeError, ByteReader, ByteWriter } from '../varint';
import type { StrokeSamples } from './stroke';
import {
  MAX_COORDINATE,
  POSITION_QUANTUM,
  PRESSURE_LEVELS,
  SAMPLE_CHANNEL,
  SAMPLE_ENCODING_VERSION,
} from './stroke';

/**
 * The persisted form of a stroke's samples (format specification §4.3):
 *
 *     samples  := version(1) = 0x01  count(varuint)  quantum(1)  channel*
 *     channel  := channelId(1)  byteLength(varuint)  data(byteLength bytes)
 *
 * Channels are columnar, delta-coded and self-delimiting, so a reader skips the ones it does not
 * know. Encoding validates its argument (a programmer error throws); decoding reads bytes any
 * replica could have written and never throws.
 */

const MIN_TILT_DEGREES = -90;
const MAX_TILT_DEGREES = 90;
const MAX_TIME_MS = 0xffff_ffff;
/** Every stored value takes at least one byte, which bounds `count` by the bytes that hold it. */
const MIN_BYTES_PER_VALUE = 1;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function assertChannelLength(name: string, actualLength: number, expectedLength: number): void {
  if (actualLength !== expectedLength) {
    throw new RangeError(`${name} must hold ${expectedLength} values, got ${actualLength}`);
  }
}

function writeChannel(writer: ByteWriter, channelId: number, data: ByteWriter): void {
  writer.writeByte(channelId);
  writer.writeVaruint(data.byteLength);
  writer.writeBytes(data.finish());
}

function encodePositions(samples: StrokeSamples): ByteWriter {
  const data = new ByteWriter(samples.count * 4);
  let previousX = 0;
  let previousY = 0;
  for (let index = 0; index < samples.count; index += 1) {
    const x = samples.positions[index * 2] ?? Number.NaN;
    const y = samples.positions[index * 2 + 1] ?? Number.NaN;
    if (!(Math.abs(x) <= MAX_COORDINATE) || !(Math.abs(y) <= MAX_COORDINATE)) {
      throw new RangeError(
        `Sample ${index} at (${x}, ${y}) is not within ±${MAX_COORDINATE} page units`,
      );
    }
    const quantisedX = Math.round(x * POSITION_QUANTUM);
    const quantisedY = Math.round(y * POSITION_QUANTUM);
    data.writeVarsint(quantisedX - previousX);
    data.writeVarsint(quantisedY - previousY);
    previousX = quantisedX;
    previousY = quantisedY;
  }
  return data;
}

function encodePressures(pressures: Float32Array): ByteWriter {
  const data = new ByteWriter(pressures.length * 2);
  let previous = 0;
  for (const pressure of pressures) {
    if (!Number.isFinite(pressure)) {
      throw new RangeError('Sample pressures must be finite');
    }
    const quantised = Math.round(clamp(pressure, 0, 1) * PRESSURE_LEVELS);
    data.writeVarsint(quantised - previous);
    previous = quantised;
  }
  return data;
}

function encodeTimes(timesMs: Uint32Array): ByteWriter {
  const data = new ByteWriter(timesMs.length * 2);
  // Stored times are relative to the first sample, and never run backwards.
  let previous = timesMs[0] ?? 0;
  for (const timeMs of timesMs) {
    const monotonic = Math.max(previous, timeMs);
    data.writeVaruint(monotonic - previous);
    previous = monotonic;
  }
  return data;
}

function encodeTilts(tiltsDegrees: Int8Array): ByteWriter {
  const data = new ByteWriter(tiltsDegrees.length * 2);
  let previousX = 0;
  let previousY = 0;
  for (let index = 0; index + 1 < tiltsDegrees.length; index += 2) {
    const tiltX = clamp(tiltsDegrees[index] ?? 0, MIN_TILT_DEGREES, MAX_TILT_DEGREES);
    const tiltY = clamp(tiltsDegrees[index + 1] ?? 0, MIN_TILT_DEGREES, MAX_TILT_DEGREES);
    data.writeVarsint(tiltX - previousX);
    data.writeVarsint(tiltY - previousY);
    previousX = tiltX;
    previousY = tiltY;
  }
  return data;
}

/**
 * Encodes samples for storage. Positions are quantised to `1 / POSITION_QUANTUM` page units and
 * pressure to `PRESSURE_LEVELS` steps; times are stored relative to the first sample.
 *
 * @throws RangeError if there is no sample, a channel's length does not match `count`, or a
 * position is not finite or lies outside `±MAX_COORDINATE`.
 */
export function encodeStrokeSamples(samples: StrokeSamples): Uint8Array {
  const { count } = samples;
  if (!Number.isInteger(count) || count < 1) {
    throw new RangeError(`A stroke needs at least one sample, got ${count}`);
  }
  assertChannelLength('positions', samples.positions.length, count * 2);
  if (samples.pressures !== null) {
    assertChannelLength('pressures', samples.pressures.length, count);
  }
  if (samples.timesMs !== null) {
    assertChannelLength('timesMs', samples.timesMs.length, count);
  }
  if (samples.tiltsDegrees !== null) {
    assertChannelLength('tiltsDegrees', samples.tiltsDegrees.length, count * 2);
  }

  const writer = new ByteWriter(count * 6 + 16);
  writer.writeByte(SAMPLE_ENCODING_VERSION);
  writer.writeVaruint(count);
  writer.writeByte(POSITION_QUANTUM);
  writeChannel(writer, SAMPLE_CHANNEL.POSITION, encodePositions(samples));
  if (samples.pressures !== null) {
    writeChannel(writer, SAMPLE_CHANNEL.PRESSURE, encodePressures(samples.pressures));
  }
  if (samples.timesMs !== null) {
    writeChannel(writer, SAMPLE_CHANNEL.TIME, encodeTimes(samples.timesMs));
  }
  if (samples.tiltsDegrees !== null) {
    writeChannel(writer, SAMPLE_CHANNEL.TILT, encodeTilts(samples.tiltsDegrees));
  }
  return writer.finish();
}

function assertFullyRead(reader: ByteReader): void {
  if (!reader.isAtEnd) {
    throw new ByteDecodeError('Channel holds more data than its values');
  }
}

function decodePositions(data: Uint8Array, count: number, quantum: number): Float32Array {
  const reader = new ByteReader(data);
  const positions = new Float32Array(count * 2);
  let x = 0;
  let y = 0;
  for (let index = 0; index < count; index += 1) {
    x += reader.readVarsint();
    y += reader.readVarsint();
    if (!Number.isSafeInteger(x) || !Number.isSafeInteger(y)) {
      throw new ByteDecodeError('Position is out of range');
    }
    positions[index * 2] = x / quantum;
    positions[index * 2 + 1] = y / quantum;
  }
  assertFullyRead(reader);
  return positions;
}

function decodePressures(data: Uint8Array, count: number): Float32Array {
  const reader = new ByteReader(data);
  const pressures = new Float32Array(count);
  let quantised = 0;
  for (let index = 0; index < count; index += 1) {
    quantised += reader.readVarsint();
    if (!Number.isSafeInteger(quantised)) {
      throw new ByteDecodeError('Pressure is out of range');
    }
    pressures[index] = clamp(quantised, 0, PRESSURE_LEVELS) / PRESSURE_LEVELS;
  }
  assertFullyRead(reader);
  return pressures;
}

function decodeTimes(data: Uint8Array, count: number): Uint32Array {
  const reader = new ByteReader(data);
  const timesMs = new Uint32Array(count);
  let timeMs = 0;
  for (let index = 0; index < count; index += 1) {
    timeMs = Math.min(MAX_TIME_MS, timeMs + reader.readVaruint());
    timesMs[index] = timeMs;
  }
  assertFullyRead(reader);
  return timesMs;
}

function decodeTilts(data: Uint8Array, count: number): Int8Array {
  const reader = new ByteReader(data);
  const tiltsDegrees = new Int8Array(count * 2);
  let tiltX = 0;
  let tiltY = 0;
  for (let index = 0; index < count; index += 1) {
    tiltX += reader.readVarsint();
    tiltY += reader.readVarsint();
    if (!Number.isSafeInteger(tiltX) || !Number.isSafeInteger(tiltY)) {
      throw new ByteDecodeError('Tilt is out of range');
    }
    tiltsDegrees[index * 2] = clamp(tiltX, MIN_TILT_DEGREES, MAX_TILT_DEGREES);
    tiltsDegrees[index * 2 + 1] = clamp(tiltY, MIN_TILT_DEGREES, MAX_TILT_DEGREES);
  }
  assertFullyRead(reader);
  return tiltsDegrees;
}

function decodeSamples(bytes: Uint8Array): StrokeSamples {
  const reader = new ByteReader(bytes);
  if (reader.readByte() !== SAMPLE_ENCODING_VERSION) {
    throw new ByteDecodeError('Unknown sample encoding version');
  }
  const count = reader.readVaruint();
  const quantum = reader.readByte();
  // Checked before anything is allocated, so a forged count cannot ask for gigabytes.
  if (count < 1 || count * 2 * MIN_BYTES_PER_VALUE > reader.remainingBytes || quantum < 1) {
    throw new ByteDecodeError('Implausible sample count or quantum');
  }

  let positions: Float32Array | null = null;
  let pressures: Float32Array | null = null;
  let timesMs: Uint32Array | null = null;
  let tiltsDegrees: Int8Array | null = null;
  const seenChannelIds = new Set<number>();
  while (!reader.isAtEnd) {
    const channelId = reader.readByte();
    const data = reader.readBytes(reader.readVaruint());
    if (seenChannelIds.has(channelId)) {
      throw new ByteDecodeError('Channel appears twice');
    }
    seenChannelIds.add(channelId);
    switch (channelId) {
      case SAMPLE_CHANNEL.POSITION:
        positions = decodePositions(data, count, quantum);
        break;
      case SAMPLE_CHANNEL.PRESSURE:
        pressures = decodePressures(data, count);
        break;
      case SAMPLE_CHANNEL.TIME:
        timesMs = decodeTimes(data, count);
        break;
      case SAMPLE_CHANNEL.TILT:
        tiltsDegrees = decodeTilts(data, count);
        break;
      default:
        // A channel from a later version: skipped by its length.
        break;
    }
  }
  if (positions === null) {
    throw new ByteDecodeError('The position channel is missing');
  }
  return { count, positions, pressures, timesMs, tiltsDegrees };
}

/**
 * Decodes stored samples, skipping channels this version does not know.
 *
 * The bytes may come from any replica, so nothing here throws: the result is `null` when they are
 * not a sample encoding this version can read — an unknown version byte, a truncated or
 * overlong channel, a missing position channel, a channel that appears twice, or no samples.
 * Out-of-range pressure, time and tilt values are clamped rather than rejected.
 */
export function decodeStrokeSamples(bytes: Uint8Array): StrokeSamples | null {
  try {
    return decodeSamples(bytes);
  } catch {
    return null;
  }
}
