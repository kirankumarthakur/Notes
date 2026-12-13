import type { IncomingMessage } from 'node:http';

/** A request body is larger than this server accepts for the route. */
export class PayloadTooLargeError extends Error {
  constructor(readonly maxBytes: number) {
    super(`The request body exceeds the limit of ${maxBytes} bytes`);
    this.name = 'PayloadTooLargeError';
  }
}

/** The client went away before the whole body had arrived. */
export class RequestAbortedError extends Error {
  constructor() {
    super('The request was aborted before its body was complete');
    this.name = 'RequestAbortedError';
  }
}

/**
 * Reads a whole request body into memory, refusing more than `maxBytes`. A declared
 * `Content-Length` over the limit is refused before a byte is read; a body that turns out longer
 * than declared, or has no declared length, is refused as soon as it crosses the limit.
 *
 * A body is only ever returned complete: if the connection dies first this rejects, so a cut
 * upload is never applied in part.
 * @throws PayloadTooLargeError
 * @throws RequestAbortedError
 */
export async function readRequestBody(
  request: IncomingMessage,
  maxBytes: number,
): Promise<Uint8Array> {
  const declaredLength = Number(request.headers['content-length']);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new PayloadTooLargeError(maxBytes);
  }
  const chunks: Buffer[] = [];
  let receivedBytes = 0;
  try {
    for await (const chunk of request as AsyncIterable<Buffer>) {
      receivedBytes += chunk.length;
      if (receivedBytes > maxBytes) {
        throw new PayloadTooLargeError(maxBytes);
      }
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      throw error;
    }
    throw new RequestAbortedError();
  }
  if (!request.complete) {
    throw new RequestAbortedError();
  }
  if (Number.isFinite(declaredLength) && receivedBytes !== declaredLength) {
    throw new RequestAbortedError();
  }
  const body = new Uint8Array(receivedBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return body;
}
