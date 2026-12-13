import { describe, expect, it } from 'vitest';
import { crc32c } from './crc32c';

const ascii = (text: string): Uint8Array => new TextEncoder().encode(text);

describe('crc32c', () => {
  it('matches the published check value', () => {
    expect(crc32c(ascii('123456789'))).toBe(0xe3069283);
  });

  it('matches the iSCSI test vectors (RFC 3720 B.4)', () => {
    expect(crc32c(new Uint8Array(32))).toBe(0x8a9136aa);
    expect(crc32c(new Uint8Array(32).fill(0xff))).toBe(0x62a8ab43);
    expect(crc32c(Uint8Array.from({ length: 32 }, (_, index) => index))).toBe(0x46dd794e);
    expect(crc32c(Uint8Array.from({ length: 32 }, (_, index) => 31 - index))).toBe(0x113fdb5c);
  });

  it('is 0 for no bytes', () => {
    expect(crc32c(new Uint8Array(0))).toBe(0);
  });

  it('can be continued across pieces', () => {
    const whole = ascii('The quick brown fox jumps over the lazy dog');
    for (let split = 0; split <= whole.length; split += 1) {
      const continued = crc32c(whole.subarray(split), crc32c(whole.subarray(0, split)));
      expect(continued).toBe(crc32c(whole));
    }
  });

  it('always returns an unsigned 32-bit integer', () => {
    for (let length = 0; length < 64; length += 1) {
      const checksum = crc32c(new Uint8Array(length).fill(length * 37));
      expect(Number.isInteger(checksum)).toBe(true);
      expect(checksum).toBeGreaterThanOrEqual(0);
      expect(checksum).toBeLessThanOrEqual(0xffffffff);
    }
  });
});
