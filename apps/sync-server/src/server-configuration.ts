import type { ListenOptions, SyncServerOptions } from './sync-server';

const DEFAULT_PORT = 8787;
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_DATA_DIRECTORY = './inkleaf-sync-data';
/** Short tokens can be guessed; this is a floor, not a recommendation. */
const MIN_TOKEN_LENGTH = 16;

export interface ServerConfiguration {
  readonly server: SyncServerOptions;
  readonly listen: Required<ListenOptions>;
}

/** The configuration is unusable; the message says which variable and why. */
export class ConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigurationError';
  }
}

/**
 * Reads the server's configuration from environment variables:
 *
 * - `INKLEAF_SYNC_TOKEN` (required): the bearer token clients present; at least 16 characters.
 * - `INKLEAF_SYNC_DATA_DIRECTORY`: where notebooks are kept. Default `./inkleaf-sync-data`.
 * - `INKLEAF_SYNC_HOST`: address to bind. Default `127.0.0.1`; put a TLS proxy in front before
 *   exposing it, since the token travels in a header.
 * - `INKLEAF_SYNC_PORT`: default 8787.
 * - `INKLEAF_SYNC_ALLOWED_ORIGIN`: the web origin of the app (e.g. `https://notes.example.org`),
 *   or `*`. Unset: no cross-origin browser access.
 * - `INKLEAF_SYNC_MAX_APPEND_BYTES`, `INKLEAF_SYNC_MAX_FILE_BYTES`: request body limits.
 * @throws ConfigurationError
 */
export function readServerConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
): ServerConfiguration {
  const token = environment['INKLEAF_SYNC_TOKEN'] ?? '';
  if (token.length < MIN_TOKEN_LENGTH) {
    throw new ConfigurationError(
      `INKLEAF_SYNC_TOKEN must be set to a secret of at least ${MIN_TOKEN_LENGTH} characters`,
    );
  }
  const allowedOrigin = readOrigin(environment['INKLEAF_SYNC_ALLOWED_ORIGIN']);
  const maxAppendBytes = readInteger(environment, 'INKLEAF_SYNC_MAX_APPEND_BYTES', 1);
  const maxWholeFileBytes = readInteger(environment, 'INKLEAF_SYNC_MAX_FILE_BYTES', 1);
  return {
    server: {
      token,
      dataDirectory: nonEmpty(environment['INKLEAF_SYNC_DATA_DIRECTORY']) ?? DEFAULT_DATA_DIRECTORY,
      allowedOrigin,
      ...(maxAppendBytes === null ? {} : { maxAppendBytes }),
      ...(maxWholeFileBytes === null ? {} : { maxWholeFileBytes }),
    },
    listen: {
      host: nonEmpty(environment['INKLEAF_SYNC_HOST']) ?? DEFAULT_HOST,
      port: readInteger(environment, 'INKLEAF_SYNC_PORT', 0, 65_535) ?? DEFAULT_PORT,
    },
  };
}

function nonEmpty(value: string | undefined): string | null {
  return value === undefined || value.trim() === '' ? null : value.trim();
}

function readInteger(
  environment: Readonly<Record<string, string | undefined>>,
  name: string,
  min: number,
  max = Number.MAX_SAFE_INTEGER,
): number | null {
  const text = nonEmpty(environment[name]);
  if (text === null) {
    return null;
  }
  const value = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new ConfigurationError(`${name} must be an integer from ${min} to ${max}, got "${text}"`);
  }
  return value;
}

/** An origin exactly as browsers send it: scheme, host and optional port, nothing after. */
function readOrigin(value: string | undefined): string | null {
  const text = nonEmpty(value);
  if (text === null || text === '*') {
    return text;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new ConfigurationError(`INKLEAF_SYNC_ALLOWED_ORIGIN is not a URL: "${text}"`);
  }
  if (url.origin === 'null' || url.origin !== text) {
    throw new ConfigurationError(
      `INKLEAF_SYNC_ALLOWED_ORIGIN must be an origin such as "${url.origin === 'null' ? 'https://notes.example.org' : url.origin}", got "${text}"`,
    );
  }
  return text;
}
