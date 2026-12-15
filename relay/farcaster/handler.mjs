const UPSTREAM =
  'https://snap.farcaster.xyz:3381/v1/submitMessage';

const ORIGIN = 'https://0xterricola.github.io';
const PATH = '/v1/submitMessage';
const MAX_BYTES = 16384;
const TIMEOUT_MS = 20000;

function response(status, allowedOrigin, extra = {}) {
  const headers = {
    'Cache-Control': 'no-store',
    'Vary': 'Origin',
    'X-Content-Type-Options': 'nosniff',
    ...extra
  };

  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = ORIGIN;
  }

  return new Response(null, { status, headers });
}

async function abortable(operation, signal) {
  signal.throwIfAborted();

  let onAbort;

  const cancelled = new Promise((_, reject) => {
    onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
  });

  try {
    return await Promise.race([
      Promise.resolve().then(() => {
        signal.throwIfAborted();
        return operation();
      }),
      cancelled
    ]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

async function readBounded(body, signal) {
  if (!body) return new Uint8Array();

  const reader = body.getReader();
  const buffer = new Uint8Array(MAX_BYTES);

  let size = 0;

  try {
    while (true) {
      const { done, value } = await abortable(
        () => reader.read(),
        signal
      );

      signal.throwIfAborted();

      if (done) break;

      if (
        !(value instanceof Uint8Array) ||
        value.byteLength > MAX_BYTES - size
      ) {
        return null;
      }

      buffer.set(value, size);
      size += value.byteLength;
    }

    return buffer.slice(0, size);
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function createFarcasterRelay({
  transport = fetch,
  admit
} = {}) {
  if (typeof transport !== 'function' ||
      typeof admit !== 'function') {
    throw new Error('Relay admission controls required');
  }

  return async function handle(request) {
    const url = new URL(request.url);

    const allowed =
      request.headers.get('origin') === ORIGIN;

    const reply = (status, headers = {}) =>
      response(status, allowed, headers);

    if (url.pathname !== PATH || url.search) {
      return reply(404);
    }

    if (!allowed) return reply(403);

    if (request.method === 'OPTIONS') {
      const method = request.headers.get(
        'access-control-request-method'
      );

      const headers = (
        request.headers.get(
          'access-control-request-headers'
        ) ?? ''
      ).split(',').map(
        value => value.trim().toLowerCase()
      ).filter(Boolean);

      if (
        method !== 'POST' ||
        headers.length !== 1 ||
        headers[0] !== 'content-type'
      ) {
        return reply(403);
      }

      return reply(204, {
        'Access-Control-Allow-Methods': 'POST',
        'Access-Control-Allow-Headers': 'Content-Type',
        'Access-Control-Max-Age': '600',
        'Vary':
          'Origin, Access-Control-Request-Method, ' +
          'Access-Control-Request-Headers'
      });
    }

    if (request.method !== 'POST') {
      return reply(405, {
        'Allow': 'POST, OPTIONS'
      });
    }

    if (
      request.headers.get('content-type') !==
        'application/octet-stream' ||
      request.headers.has('content-encoding')
    ) {
      return reply(415);
    }

    const length = request.headers.get('content-length');

    if (length !== null) {
      if (!/^[0-9]+$/.test(length)) {
        return reply(400);
      }

      if (Number(length) > MAX_BYTES) {
        return reply(413);
      }
    }

    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(TIMEOUT_MS)
    ]);

    // Admission must be supplied by the deployment adapter.
    // Origin checks alone are not authentication.
    try {
      const admitted = await abortable(
        () => admit(request, signal),
        signal
      );

      if (admitted !== true) {
        return reply(429);
      }
    } catch {
      return reply(503);
    }

    let bytes;

    try {
      bytes = await readBounded(request.body, signal);
      signal.throwIfAborted();
    } catch {
      return reply(signal.aborted ? 408 : 400);
    }

    if (bytes === null) return reply(413);

    if (
      bytes.byteLength === 0 ||
      (
        length !== null &&
        Number(length) !== bytes.byteLength
      )
    ) {
      return reply(400);
    }

    // Exactly one submission attempt.
    // No caller-controlled upstream, cookies or credentials.
    try {
      signal.throwIfAborted();

      const upstream = await abortable(
        () => transport(UPSTREAM, {
          method: 'POST',
          body: bytes,
          signal,
          redirect: 'error',
          credentials: 'omit',
          cache: 'no-store',
          referrerPolicy: 'no-referrer',
          headers: {
            'Content-Type': 'application/octet-stream'
          }
        }),
        signal
      );

      void upstream.body?.cancel().catch(() => {});

      signal.throwIfAborted();

      // HTTP success is admission evidence, not confirmation.
      // Every other upstream outcome remains uncertain.
      return reply(upstream.ok ? 202 : 502);
    } catch {
      return reply(502);
    }
  };
}
