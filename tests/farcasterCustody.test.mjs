import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  entryPoints: ['src/auth/reactionCustody.ts'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
  logLevel: 'silent'
});

const {
  createFarcasterCustodyVerifier,
  createReactionCustodyVerifier
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const FID = '21024';

const ADDRESS =
  '0x1234567890123456789012345678901234567890';

const NATIVE_FID = '4294967296';

const FARCASTER_NODES = [
  'https://snap.farcaster.xyz:3381',
  'https://crackle.farcaster.xyz:3381'
];

const HYPERSNAP_NODES = [
  'https://haatz.quilibrium.com',
  'https://hypersnap.imgnai.com'
];

const signal = () => new AbortController().signal;

function fixture(factory, status = 503) {
  const calls = [];

  const verifier = factory(async (url, options) => {
    calls.push({
      url: String(url),
      options
    });

    return new Response(
      JSON.stringify({ error: 'Unavailable' }),
      {
        status,
        headers: {
          'Content-Type': 'application/json'
        }
      }
    );
  });

  return { verifier, calls };
}

test('Farcaster custody discovery uses fixed native nodes',
  async () => {
    const f = fixture(createFarcasterCustodyVerifier);

    await assert.rejects(
      f.verifier.verify(FID, ADDRESS, signal())
    );

    assert.deepEqual(
      f.calls.map(call => call.url),
      FARCASTER_NODES.map(node =>
        node +
        '/v1/onChainIdRegistryEventByAddress' +
        '?address=' + ADDRESS
      )
    );

    for (const call of f.calls) {
      assert.equal(call.options.method, 'GET');
      assert.equal(call.options.credentials, 'omit');
      assert.equal(call.options.redirect, 'error');
      assert.equal(call.options.cache, 'no-store');
      assert.equal(call.options.referrerPolicy, 'no-referrer');
    }
  }
);

test('Farcaster cannot enter Hypersnap native account lookup',
  async () => {
    const f = fixture(createFarcasterCustodyVerifier);

    await assert.rejects(
      f.verifier.verify(NATIVE_FID, ADDRESS, signal())
    );

    assert.ok(f.calls.every(call =>
      FARCASTER_NODES.some(node =>
        call.url.startsWith(node + '/')
      ) &&
      call.url.includes('/v1/onChainIdRegistryEventByAddress') &&
      !call.url.includes('/v1/nativeAccount')
    ));
  }
);

test('Hypersnap native account resolution remains unchanged',
  async () => {
    const f = fixture(createReactionCustodyVerifier);

    await assert.rejects(
      f.verifier.verify(NATIVE_FID, ADDRESS, signal())
    );

    assert.deepEqual(
      f.calls.map(call => call.url),
      HYPERSNAP_NODES.map(node =>
        node + '/v1/nativeAccount?fid=' + NATIVE_FID
      )
    );
  }
);

test('Hypersnap legacy custody remains independently routed',
  async () => {
    const f = fixture(createReactionCustodyVerifier);

    await assert.rejects(
      f.verifier.verify(FID, ADDRESS, signal())
    );

    assert.deepEqual(
      f.calls.map(call => call.url),
      HYPERSNAP_NODES.map(node =>
        node +
        '/v1/onChainIdRegistryEventByAddress' +
        '?address=' + ADDRESS
      )
    );
  }
);

test('malformed native registry responses fail closed',
  async () => {
    const f = fixture(createFarcasterCustodyVerifier, 200);

    await assert.rejects(
      f.verifier.verify(FID, ADDRESS, signal())
    );

    assert.equal(f.calls.length, 2);

    assert.ok(f.calls.every(call =>
      FARCASTER_NODES.some(node =>
        call.url.startsWith(node + '/')
      )
    ));
  }
);

test('invalid custody identities perform no network requests',
  async () => {
    const f = fixture(createFarcasterCustodyVerifier);

    for (const fid of [
      '0',
      '01',
      '-1',
      '21024&fid=1',
      '18446744073709551616'
    ]) {
      await assert.rejects(
        f.verifier.verify(fid, ADDRESS, signal())
      );
    }

    for (const address of [
      '0x' + '0'.repeat(40),
      ADDRESS + '&fid=1',
      'invalid'
    ]) {
      await assert.rejects(
        f.verifier.verify(FID, address, signal())
      );
    }

    assert.equal(f.calls.length, 0);
  }
);

test('aborted custody verification performs no requests',
  async () => {
    const f = fixture(createFarcasterCustodyVerifier);

    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      f.verifier.verify(FID, ADDRESS, controller.signal)
    );

    assert.equal(f.calls.length, 0);
  }
);
