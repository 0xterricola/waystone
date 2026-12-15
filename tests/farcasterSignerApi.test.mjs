import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export {
        createFarcasterSignerApi,
        createReactionSignerApi
      } from './src/auth/reactionSignerApi';

      export {
        parseSignerNonces
      } from './src/auth/reactionSignerState';
    `,
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
  logLevel: 'silent'
});

const {
  createFarcasterSignerApi,
  createReactionSignerApi,
  parseSignerNonces
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text).toString('base64')
);

const FID = '21024';

const KEY =
  '0xd75a980182b10ab7d54bfed3c964073a' +
  '0ee172f3daa62325af021a68f707511a';

const NODES = [
  'https://snap.farcaster.xyz:3381',
  'https://crackle.farcaster.xyz:3381'
];

const noncePayload = {
  signers: [],
  gaslessSignerCount: 5,
  gaslessSignerLimit: 1000,
  currentUserNonce: 1795991822,
  requesterFidNonces: {
    [FID]: 2
  }
};

function json(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json'
    }
  });
}

const signal = () => new AbortController().signal;

test('Farcaster nonces use only native nodes and literal brackets',
  async () => {
    const calls = [];

    const api = createFarcasterSignerApi(
      async (url, options) => {
        calls.push(String(url));

        assert.equal(options.method, 'GET');
        assert.equal(options.credentials, 'omit');
        assert.equal(options.redirect, 'error');
        assert.equal(options.cache, 'no-store');

        return json(noncePayload);
      }
    );

    const result = await api.getNonces(FID, signal());

    assert.deepEqual(
      result,
      parseSignerNonces(noncePayload, FID)
    );

    assert.deepEqual(calls, NODES.map(node =>
      node + '/v1/signersByFid?fid=21024' +
      '&pageSize=1&requesterFids[0]=21024'
    ));
  }
);

test('Farcaster refuses conflicting user nonces', async () => {
  const api = createFarcasterSignerApi(async url =>
    json({
      ...noncePayload,
      currentUserNonce: String(url).includes('crackle.')
        ? 1795991823
        : 1795991822
    })
  );

  await assert.rejects(api.getNonces(FID, signal()));
});

test('Farcaster refuses conflicting requester nonces', async () => {
  const api = createFarcasterSignerApi(async url =>
    json({
      ...noncePayload,
      requesterFidNonces: {
        [FID]: String(url).includes('crackle.') ? 3 : 2
      }
    })
  );

  await assert.rejects(api.getNonces(FID, signal()));
});

test('missing requester nonce is not interpreted as zero',
  async () => {
    const payload = { ...noncePayload };
    delete payload.requesterFidNonces;

    const api = createFarcasterSignerApi(
      async () => json(payload)
    );

    await assert.rejects(api.getNonces(FID, signal()));
  }
);

test('Farcaster failure never falls back to Hypersnap',
  async () => {
    const calls = [];

    const api = createFarcasterSignerApi(async url => {
      calls.push(String(url));
      return json({}, 503);
    });

    await assert.rejects(api.getNonces(FID, signal()));

    assert.equal(calls.length, 2);

    assert.ok(calls.every(url =>
      NODES.some(node => url.startsWith(node + '/'))
    ));
  }
);

test('Hypersnap keeps its original confirmation pair',
  async () => {
    const calls = [];

    const api = createReactionSignerApi(async url => {
      calls.push(new URL(url).origin);
      return json(noncePayload);
    });

    await api.getNonces(FID, signal());

    assert.deepEqual(calls, [
      'https://haatz.quilibrium.com',
      'https://hypersnap.imgnai.com'
    ]);
  }
);

test('invalid FIDs cannot inject requester query parameters',
  async () => {
    let calls = 0;

    const api = createFarcasterSignerApi(async () => {
      calls++;
      return json(noncePayload);
    });

    for (const fid of [
      '0',
      '01',
      '-1',
      '21024&fid=1',
      '18446744073709551616'
    ]) {
      await assert.rejects(api.getNonces(fid, signal()));
    }

    assert.equal(calls, 0);
  }
);

test('generic HTTP 400 is not signer absence',
  async () => {
    const api = createFarcasterSignerApi(async () =>
      json({ error: 'Bad request' }, 400)
    );

    await assert.rejects(
      api.confirmSignerAbsent(FID, KEY, signal())
    );
  }
);

test('aborted native lookup performs no requests',
  async () => {
    let calls = 0;

    const api = createFarcasterSignerApi(async () => {
      calls++;
      return json(noncePayload);
    });

    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      api.getNonces(FID, controller.signal)
    );

    assert.equal(calls, 0);
  }
);
