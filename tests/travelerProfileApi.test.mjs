import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  entryPoints: ['src/protocol/api.ts'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
  logLevel: 'silent'
});

const requests = [];
const originalFetch = globalThis.fetch;

let failFarcaster = false;

globalThis.fetch = async (input, options) => {
  const url = new URL(String(input));

  if (url.pathname === '/v1/info') {
    return new Response(JSON.stringify({
      shardInfos: [
        { shardId: 1, maxHeight: 100 }
      ]
    }));
  }

  assert.equal(
    url.pathname,
    '/v1/userDataByFid'
  );

  requests.push(url);

  options?.signal?.throwIfAborted();

  const farcaster =
    url.hostname.endsWith('.farcaster.xyz');

  if (farcaster && failFarcaster) {
    return new Response('', { status: 503 });
  }

  return new Response(JSON.stringify({
    messages: [{
      data: {
        fid: url.searchParams.get('fid'),
        userDataBody: {
          type: 'USER_DATA_TYPE_DISPLAY',
          value: farcaster
            ? 'Farcaster traveler'
            : 'Hypersnap traveler'
        }
      }
    }]
  }));
};

const {
  getTravelerProfile,
  NETWORKS
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const signal = new AbortController().signal;

test('Strict API resolves identical FIDs independently', async () => {
  const a = await getTravelerProfile({
    network: 'farcaster',
    fid: '21024'
  }, signal);

  const b = await getTravelerProfile({
    network: 'hypersnap',
    fid: '21024'
  }, signal);

  assert.equal(a.identity, 'farcaster:21024');
  assert.equal(b.identity, 'hypersnap:21024');

  assert.equal(a.display, 'Farcaster traveler');
  assert.equal(b.display, 'Hypersnap traveler');

  assert.equal(
    requests[0].origin,
    new URL(NETWORKS.farcaster.node).origin
  );

  assert.equal(
    requests[1].origin,
    new URL(NETWORKS.hypersnap.node).origin
  );
});

test('Strict API never falls back across networks', async () => {
  failFarcaster = true;

  const before = requests.length;

  try {
    await assert.rejects(() =>
      getTravelerProfile({
        network: 'farcaster',
        fid: '21024'
      }, signal)
    );

    assert.equal(requests.length, before + 1);

    assert.equal(
      requests[before].origin,
      new URL(NETWORKS.farcaster.node).origin
    );
  } finally {
    failFarcaster = false;
  }
});

test('Strict API never requests unsafe account identifiers', async () => {
  const before = requests.length;

  for (const fid of [
    '18446744073709551615',
    '9007199254740993',
    '01',
    '0',
    '-1',
    '1e3'
  ]) {
    assert.equal(await getTravelerProfile({
      network: 'hypersnap',
      fid
    }, signal), null);
  }

  assert.equal(requests.length, before);
});

test('Cancelled lookup never starts a profile request', async () => {
  const controller = new AbortController();
  controller.abort();

  const before = requests.length;

  await assert.rejects(() =>
    getTravelerProfile({
      network: 'hypersnap',
      fid: '21024'
    }, controller.signal)
  );

  assert.equal(requests.length, before);
});

test.after(() => {
  globalThis.fetch = originalFetch;
});
