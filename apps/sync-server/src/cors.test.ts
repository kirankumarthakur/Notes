import { describe, expect, it } from 'vitest';
import { corsHeaders } from './cors';

describe('corsHeaders', () => {
  it('sends nothing when no origin is configured', () => {
    expect(corsHeaders('https://notes.example.org', null)).toEqual({});
    expect(corsHeaders(undefined, null)).toEqual({});
  });

  it('allows the configured origin and lets caches tell origins apart', () => {
    const headers = corsHeaders('https://notes.example.org', 'https://notes.example.org');
    expect(headers['Access-Control-Allow-Origin']).toBe('https://notes.example.org');
    expect(headers['Vary']).toBe('Origin');
    expect(headers['Access-Control-Allow-Methods']).toBe('GET, PUT, POST, DELETE, OPTIONS');
    expect(headers['Access-Control-Allow-Headers']).toBe('Authorization, Content-Type, Range');
    expect(headers['Access-Control-Expose-Headers']).toBe('Content-Range, Accept-Ranges');
  });

  it('never allows credentials: the token is the only one', () => {
    for (const allowedOrigin of ['*', 'https://notes.example.org']) {
      expect(
        corsHeaders('https://notes.example.org', allowedOrigin)['Access-Control-Allow-Credentials'],
      ).toBeUndefined();
    }
  });

  it.each([undefined, 'https://evil.example', 'http://notes.example.org', 'null'])(
    'allows nothing to the origin %j',
    (requestOrigin) => {
      expect(corsHeaders(requestOrigin, 'https://notes.example.org')).toEqual({ Vary: 'Origin' });
    },
  );

  it('allows any origin with *', () => {
    expect(corsHeaders('https://anything.example', '*')['Access-Control-Allow-Origin']).toBe('*');
    expect(corsHeaders(undefined, '*')['Access-Control-Allow-Origin']).toBe('*');
  });
});
