import { describe, expect, it } from 'vitest';
import { isAuthorized } from './bearer-token';

describe('isAuthorized', () => {
  it('accepts exactly the expected bearer token', () => {
    expect(isAuthorized('Bearer s3cret-token', 's3cret-token')).toBe(true);
    expect(isAuthorized('bearer s3cret-token', 's3cret-token')).toBe(true);
    expect(isAuthorized('Bearer   s3cret-token', 's3cret-token')).toBe(true);
  });

  it.each([
    undefined,
    '',
    'Bearer',
    'Bearer ',
    's3cret-token',
    'Basic s3cret-token',
    'Bearer s3cret-toke',
    'Bearer s3cret-token ',
    'Bearer s3cret-tokenx',
    'Bearer S3CRET-TOKEN',
    'Bearer x',
  ])('refuses %j', (header) => {
    expect(isAuthorized(header, 's3cret-token')).toBe(false);
  });

  it('compares tokens of any length and content without throwing', () => {
    expect(isAuthorized(`Bearer ${'x'.repeat(10_000)}`, 's3cret-token')).toBe(false);
    expect(isAuthorized('Bearer päßwörd-✓', 'päßwörd-✓')).toBe(true);
  });
});
