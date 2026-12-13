import { createHash, timingSafeEqual } from 'node:crypto';

const BEARER_PREFIX = /^Bearer +/i;

/**
 * True when an `Authorization` header carries exactly `expectedToken` as a bearer token.
 *
 * Both tokens are hashed first, so the comparison always runs over 32 bytes: its duration says
 * nothing about the token's length or about how many leading characters were right.
 */
export function isAuthorized(
  authorizationHeader: string | undefined,
  expectedToken: string,
): boolean {
  if (authorizationHeader === undefined || !BEARER_PREFIX.test(authorizationHeader)) {
    return false;
  }
  const presentedToken = authorizationHeader.replace(BEARER_PREFIX, '');
  return timingSafeEqual(digestOf(presentedToken), digestOf(expectedToken));
}

function digestOf(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}
