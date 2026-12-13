/** Methods the API uses, as announced to browsers. */
const ALLOWED_METHODS = 'GET, PUT, POST, DELETE, OPTIONS';
/** Request headers a browser client sends beyond the safelisted ones. */
const ALLOWED_HEADERS = 'Authorization, Content-Type, Range';
/** Response headers a browser client needs to read. */
const EXPOSED_HEADERS = 'Content-Range, Accept-Ranges';
const PREFLIGHT_MAX_AGE_SECONDS = '600';

/**
 * The CORS headers for a response to a request from `requestOrigin`. Empty unless that origin is
 * the configured one (or every origin is allowed with `*`): a browser then refuses the response
 * to the page that asked. Authentication is by bearer token, never by cookie, so credentials
 * are not allowed.
 */
export function corsHeaders(
  requestOrigin: string | undefined,
  allowedOrigin: string | null,
): Record<string, string> {
  if (allowedOrigin === null) {
    return {};
  }
  if (allowedOrigin === '*') {
    return withAllowances('*');
  }
  // The answer depends on who asks; caches must not hand it to another origin.
  const headers: Record<string, string> = { Vary: 'Origin' };
  return requestOrigin === allowedOrigin
    ? { ...headers, ...withAllowances(allowedOrigin) }
    : headers;
}

function withAllowances(origin: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': ALLOWED_METHODS,
    'Access-Control-Allow-Headers': ALLOWED_HEADERS,
    'Access-Control-Expose-Headers': EXPOSED_HEADERS,
    'Access-Control-Max-Age': PREFLIGHT_MAX_AGE_SECONDS,
  };
}
