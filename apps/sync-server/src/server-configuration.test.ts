import { describe, expect, it } from 'vitest';
import { ConfigurationError, readServerConfiguration } from './server-configuration';

const TOKEN = 'a-long-enough-secret';

describe('readServerConfiguration', () => {
  it('needs only a token and fills in the defaults', () => {
    expect(readServerConfiguration({ INKLEAF_SYNC_TOKEN: TOKEN })).toEqual({
      server: { token: TOKEN, dataDirectory: './inkleaf-sync-data', allowedOrigin: null },
      listen: { host: '127.0.0.1', port: 8787 },
    });
  });

  it('reads every variable', () => {
    expect(
      readServerConfiguration({
        INKLEAF_SYNC_TOKEN: TOKEN,
        INKLEAF_SYNC_DATA_DIRECTORY: ' /srv/inkleaf ',
        INKLEAF_SYNC_HOST: '0.0.0.0',
        INKLEAF_SYNC_PORT: '9000',
        INKLEAF_SYNC_ALLOWED_ORIGIN: 'https://notes.example.org',
        INKLEAF_SYNC_MAX_APPEND_BYTES: '2097152',
        INKLEAF_SYNC_MAX_FILE_BYTES: '1048576',
      }),
    ).toEqual({
      server: {
        token: TOKEN,
        dataDirectory: '/srv/inkleaf',
        allowedOrigin: 'https://notes.example.org',
        maxAppendBytes: 2_097_152,
        maxWholeFileBytes: 1_048_576,
      },
      listen: { host: '0.0.0.0', port: 9000 },
    });
  });

  it('treats blank variables as unset', () => {
    const configuration = readServerConfiguration({
      INKLEAF_SYNC_TOKEN: TOKEN,
      INKLEAF_SYNC_PORT: ' ',
      INKLEAF_SYNC_ALLOWED_ORIGIN: '',
      INKLEAF_SYNC_DATA_DIRECTORY: '',
    });
    expect(configuration.listen.port).toBe(8787);
    expect(configuration.server.allowedOrigin).toBeNull();
    expect(configuration.server.dataDirectory).toBe('./inkleaf-sync-data');
  });

  it.each([undefined, '', 'short'])('refuses the token %j', (token) => {
    expect(() => readServerConfiguration({ INKLEAF_SYNC_TOKEN: token })).toThrow(
      ConfigurationError,
    );
  });

  it.each(['-1', '65536', '80.5', 'http', '0x50'])('refuses the port %j', (port) => {
    expect(() =>
      readServerConfiguration({ INKLEAF_SYNC_TOKEN: TOKEN, INKLEAF_SYNC_PORT: port }),
    ).toThrow(/INKLEAF_SYNC_PORT/);
  });

  it('accepts port 0 for any free port and * for any origin', () => {
    const configuration = readServerConfiguration({
      INKLEAF_SYNC_TOKEN: TOKEN,
      INKLEAF_SYNC_PORT: '0',
      INKLEAF_SYNC_ALLOWED_ORIGIN: '*',
    });
    expect(configuration.listen.port).toBe(0);
    expect(configuration.server.allowedOrigin).toBe('*');
  });

  it.each([
    'notes.example.org',
    'https://notes.example.org/',
    'https://notes.example.org/app',
    'HTTPS://Notes.Example.org',
    'file:///home',
  ])('refuses %j as an origin', (origin) => {
    expect(() =>
      readServerConfiguration({ INKLEAF_SYNC_TOKEN: TOKEN, INKLEAF_SYNC_ALLOWED_ORIGIN: origin }),
    ).toThrow(/INKLEAF_SYNC_ALLOWED_ORIGIN/);
  });

  it('refuses size limits that are not positive integers', () => {
    expect(() =>
      readServerConfiguration({ INKLEAF_SYNC_TOKEN: TOKEN, INKLEAF_SYNC_MAX_APPEND_BYTES: '0' }),
    ).toThrow(/INKLEAF_SYNC_MAX_APPEND_BYTES/);
    expect(() =>
      readServerConfiguration({ INKLEAF_SYNC_TOKEN: TOKEN, INKLEAF_SYNC_MAX_FILE_BYTES: '1MB' }),
    ).toThrow(/INKLEAF_SYNC_MAX_FILE_BYTES/);
  });
});
