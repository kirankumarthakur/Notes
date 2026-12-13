/** The Castagnoli polynomial, bit-reversed. */
const REVERSED_POLYNOMIAL = 0x82f63b78;

const TABLE = createTable();

function createTable(): Uint32Array {
  const table = new Uint32Array(256);
  for (let byte = 0; byte < 256; byte += 1) {
    let remainder = byte;
    for (let bit = 0; bit < 8; bit += 1) {
      remainder = (remainder & 1) === 1 ? (remainder >>> 1) ^ REVERSED_POLYNOMIAL : remainder >>> 1;
    }
    table[byte] = remainder >>> 0;
  }
  return table;
}

/**
 * CRC-32C (Castagnoli) of `bytes`, as an unsigned 32-bit integer.
 *
 * Pass the result of an earlier call as `previous` to checksum data that arrives in pieces:
 * `crc32c(b, crc32c(a))` equals the checksum of `a` followed by `b`.
 */
export function crc32c(bytes: Uint8Array, previous = 0): number {
  let remainder = ~previous >>> 0;
  for (let index = 0; index < bytes.length; index += 1) {
    remainder =
      (TABLE[(remainder ^ (bytes[index] as number)) & 0xff] as number) ^ (remainder >>> 8);
  }
  return ~remainder >>> 0;
}
