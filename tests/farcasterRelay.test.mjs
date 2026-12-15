import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createFarcasterRelay
} from '../relay/farcaster/handler.mjs';

const ORIGIN = 'https://0xterricola.github.io';
const URL = 'https://relay.example/v1/submitMessage';
const UPSTREAM =
  'https://snap.farcaster.xyz:3381/v1/submitMessage';

const BYTES = Uint8Array.of(10, 2, 8, 1);

function request({
  url = URL,
  method = 'POST',
  body = BYTES,
  headers = {},
  signal
} = {}) {
  return new Request(url, {
    method,
    headers: {
      Origin: ORIGIN,
      'Content-Type': 'application/octet-stream',
      ...headers
    },
    body: method === 'POST' ? body : undefined,
    duplex: 'half',
    signal
  });
}

function fixture({
  admit = async () => true,
  upstreamStatus = 200,
  transport
} = {}) {
  const calls = [];

  const relay = createFarcasterRelay({
    admit,

    transport: async (url, options) => {
      calls.push({ url, options });

      if (transport) {
        return transport(url, options);
      }

      return new Response('upstream body not exposed', {
        status: upstreamStatus
      });
    }
  });

  return { relay, calls };
}

test('relay requires admission controls', () => {
  assert.throws(() => createFarcasterRelay());
});

test('valid preflight performs no upstream requests',
  async () => {
    const f = fixture();

    const result = await f.relay(request({
      method: 'OPTIONS',
      headers: {
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type'
      }
    }));

    assert.equal(result.status, 204);

    assert.equal(
      result.headers.get('access-control-allow-origin'),
      ORIGIN
    );

    assert.equal(
      result.headers.get('access-control-allow-methods'),
      'POST'
    );

    assert.equal(f.calls.length, 0);
  }
);

test('foreign origins and unsupported preflights rejected',
  async () => {
    const f = fixture();

    const foreign = await f.relay(request({
      headers: { Origin: 'https://foreign.example' }
    }));

    assert.equal(foreign.status, 403);

    assert.equal(
      foreign.headers.has('access-control-allow-origin'),
      false
    );

    const preflight = await f.relay(request({
      method: 'OPTIONS',
      headers: {
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization'
      }
    }));

    assert.equal(preflight.status, 403);
    assert.equal(f.calls.length, 0);
  }
);

test('fixed route rejects query and alternate destinations',
  async () => {
    const f = fixture();

    for (const url of [
      URL + '?upstream=https://other.example',
      'https://relay.example/other'
    ]) {
      const result = await f.relay(request({ url }));

      assert.equal(result.status, 404);
    }

    assert.equal(f.calls.length, 0);
  }
);

test('unsupported methods and encodings rejected',
  async () => {
    const f = fixture();

    assert.equal(
      (await f.relay(request({ method: 'GET' }))).status,
      405
    );

    for (const headers of [
      { 'Content-Type': 'application/json' },
      { 'Content-Encoding': 'gzip' }
    ]) {
      assert.equal(
        (await f.relay(request({ headers }))).status,
        415
      );
    }

    assert.equal(f.calls.length, 0);
  }
);

test('denied or failed admission never submits',
  async () => {
    const denied = fixture({
      admit: async () => false
    });

    const failed = fixture({
      admit: async () => {
        throw new Error('Rate limiter unavailable');
      }
    });

    assert.equal(
      (await denied.relay(request())).status,
      429
    );

    assert.equal(
      (await failed.relay(request())).status,
      503
    );

    assert.equal(denied.calls.length, 0);
    assert.equal(failed.calls.length, 0);
  }
);

test('declared and streaming oversize bodies rejected',
  async () => {
    const f = fixture();

    assert.equal(
      (await f.relay(request({
        headers: { 'Content-Length': '16385' }
      }))).status,
      413
    );

    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new Uint8Array(8192));
        controller.enqueue(new Uint8Array(8193));
        controller.close();
      }
    });

    assert.equal(
      (await f.relay(request({ body: stream }))).status,
      413
    );

    assert.equal(f.calls.length, 0);
  }
);

test('empty and mismatched bodies rejected', async () => {
  const f = fixture();

  assert.equal(
    (await f.relay(request({
      body: new Uint8Array()
    }))).status,
    400
  );

  assert.equal(
    (await f.relay(request({
      headers: { 'Content-Length': '5' }
    }))).status,
    400
  );

  assert.equal(f.calls.length, 0);
});

test('envelope forwarded unchanged exactly once',
  async () => {
    const f = fixture();

    const result = await f.relay(request({
      headers: {
        Authorization: 'synthetic-not-forwarded',
        Cookie: 'synthetic=not-forwarded'
      }
    }));

    assert.equal(result.status, 202);
    assert.equal(await result.text(), '');
    assert.equal(f.calls.length, 1);

    const { url, options } = f.calls[0];

    assert.equal(url, UPSTREAM);
    assert.equal(options.method, 'POST');
    assert.deepEqual(options.body, BYTES);
    assert.equal(options.redirect, 'error');
    assert.equal(options.credentials, 'omit');

    assert.deepEqual(options.headers, {
      'Content-Type': 'application/octet-stream'
    });
  }
);

test('maximum permitted body is forwarded unchanged',
  async () => {
    const f = fixture();
    const body = new Uint8Array(16384).fill(42);

    const result = await f.relay(request({
      body,
      headers: { 'Content-Length': '16384' }
    }));

    assert.equal(result.status, 202);
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.calls[0].options.body, body);
  }
);

test('upstream errors remain uncertain without retries',
  async () => {
    for (const upstreamStatus of [
      400, 401, 403, 429, 500, 503
    ]) {
      const f = fixture({ upstreamStatus });

      const result = await f.relay(request());

      assert.equal(result.status, 502);
      assert.equal(await result.text(), '');
      assert.equal(f.calls.length, 1);
    }

    const f = fixture({
      transport: async () => {
        throw new Error('Synthetic transport failure');
      }
    });

    assert.equal(
      (await f.relay(request())).status,
      502
    );

    assert.equal(f.calls.length, 1);
  }
);

test('cancelled admission cannot initiate submission',
  async () => {
    const controller = new AbortController();

    const f = fixture({
      admit: async () => {
        controller.abort();
        return true;
      }
    });

    const result = await f.relay(request({
      signal: controller.signal
    }));

    assert.equal(result.status, 503);
    assert.equal(f.calls.length, 0);
  }
);
