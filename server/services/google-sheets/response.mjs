export const GOOGLE_RESPONSE_BYTES = 32 * 1024 * 1024;

export function cancelGoogleBody(body) {
  if (body?.cancel) void body.cancel().catch(() => {});
  else body?.destroy?.();
}

export function checkGoogleStatus(response) {
  const status = Number(response.status || 200);
  if (status >= 200 && status < 300) return;
  // Do not let Gaxios's stream-error branch collect an unbounded error body.
  cancelGoogleBody(response.data);
  throw Object.assign(new Error('GOOGLE_REQUEST_REJECTED'), { response: { status } });
}

// Gaxios's JSON mode only trusts Content-Length. Stream the already-decoded
// transport body instead; compressed/headerless bodies receive the same cap.
export async function readGoogleJson(body, signal) {
  const chunks = [];
  let bytes = 0, complete = false;
  const reader = body?.getReader?.();
  if (!reader && !body?.[Symbol.asyncIterator]) throw new Error('INVALID_GOOGLE_STREAM');
  const cancel = () => {
    if (reader) void reader.cancel().catch(() => {});
    else body.destroy?.();
  };
  signal?.addEventListener('abort', cancel, { once: true });
  function accept(value) {
    signal?.throwIfAborted();
    const chunk = Buffer.isBuffer(value) ? value : typeof value === 'string' ? Buffer.from(value) : Buffer.from(value.buffer, value.byteOffset, value.byteLength);
    // Reject BEFORE retaining/copying the oversize chunk or decoding/parsing.
    if (chunk.length > GOOGLE_RESPONSE_BYTES - bytes) throw new Error('GOOGLE_RESPONSE_TOO_LARGE');
    bytes += chunk.length;
    chunks.push(chunk);
  }
  try {
    signal?.throwIfAborted();
    if (reader) {
      for (;;) { const { done, value } = await reader.read(); if (done) break; accept(value); }
    } else {
      for await (const chunk of body) accept(chunk);
    }
    signal?.throwIfAborted();
    complete = true;
    return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
  } finally {
    signal?.removeEventListener('abort', cancel);
    if (!complete) cancel();
    reader?.releaseLock();
  }
}