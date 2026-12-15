import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { hashTypedData } from 'viem';

const compiled = await build({
  stdin: {
    contents: `
      export {
        createReactionAuthorization
      } from './src/auth/reactionAuthorization';

      export {
        encodeReactionKeyAdd,
        encodeReactionKeySelfRemove
      } from './src/protocol/keyMessage';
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
  createReactionAuthorization,
  encodeReactionKeyAdd,
  encodeReactionKeySelfRemove
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

// Synthetic inputs only. No valid signatures or network requests.
const input = Object.freeze({
  fid: '21024',
  custody: '0x' + '12'.repeat(20),
  publicKey: '0x' + '42'.repeat(32),
  currentUserNonce: 7,
  timestamp: 180000000
});

test('authorization domain has no fork-specific identifier', () => {
  const auth = createReactionAuthorization(input);

  for (const payload of [auth.request, auth.keyAdd]) {
    assert.deepEqual(payload.domain, {
      name: 'Farcaster KeyAdd',
      version: '1',
      chainId: 1
    });

    assert.equal('network' in payload.message, false);
    assert.equal('verifyingContract' in payload.domain, false);
    assert.equal('salt' in payload.domain, false);
  }
});

test('local network labels do not separate typed-data digests', () => {
  const a = createReactionAuthorization({
    ...input,
    network: 'hypersnap'
  });

  const b = createReactionAuthorization({
    ...input,
    network: 'farcaster'
  });

  assert.equal(
    hashTypedData(a.request),
    hashTypedData(b.request)
  );

  assert.equal(
    hashTypedData(a.keyAdd),
    hashTypedData(b.keyAdd)
  );
});

test('independent posting keys produce distinct approval digests', () => {
  const a = createReactionAuthorization(input);

  const b = createReactionAuthorization({
    ...input,
    publicKey: '0x' + '43'.repeat(32)
  });

  assert.notEqual(
    hashTypedData(a.request),
    hashTypedData(b.request)
  );

  assert.notEqual(
    hashTypedData(a.keyAdd),
    hashTypedData(b.keyAdd)
  );
});

test('local network labels do not separate key message encodings', () => {
  const fixture = {
    fid: input.fid,
    publicKey: input.publicKey,
    timestamp: input.timestamp,
    deadline: input.timestamp + 300,
    nonce: 8,
    custodySignature: '0x' + '11'.repeat(65),
    metadata: '0x' + '22'.repeat(288)
  };

  for (const encode of [
    encodeReactionKeyAdd,
    encodeReactionKeySelfRemove
  ]) {
    assert.deepEqual(
      encode({ ...fixture, network: 'hypersnap' }),
      encode({ ...fixture, network: 'farcaster' })
    );
  }
});
