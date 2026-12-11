import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/auth/identity.ts', import.meta.url),
  'utf8'
);

const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext
  }
});

const {
  identityId,
  createSessionKey,
  identityNonce
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const audience = 'https://0xterricola.github.io/waystone/';

test('identity is network qualified', () => {
  assert.notEqual(
    identityId({ network: 'farcaster', fid: '123' }),
    identityId({ network: 'hypersnap', fid: '123' })
  );
});

test('native Hypersnap identifiers retain precision', () => {
  assert.equal(
    identityId({
      network: 'hypersnap',
      fid: '4294967354'
    }),
    'hypersnap:4294967354'
  );
});

test('invalid identifiers and networks are rejected', () => {
  for (const fid of ['0', '-1', '01', '1.2',
    '18446744073709551616']) {
    assert.throws(() =>
      identityId({ network: 'farcaster', fid })
    );
  }

  assert.throws(() =>
    identityId({ network: 'unknown', fid: '1' })
  );
});

test('session private key cannot be exported', async () => {
  const key = await createSessionKey();

  assert.equal(key.privateKey.extractable, false);
  assert.match(key.publicKey, /^04[0-9a-f]{128}$/);
  assert.match(key.challenge, /^[0-9a-f]{64}$/);

  await assert.rejects(() =>
    crypto.subtle.exportKey('pkcs8', key.privateKey)
  );
});

test('session nonce binds network, audience, key and challenge', async () => {
  const a = await createSessionKey();
  const b = await createSessionKey();

  const nonce = await identityNonce(
    'farcaster', audience, a.publicKey, a.challenge
  );

  assert.match(nonce, /^[0-9a-f]{64}$/);

  assert.equal(nonce, await identityNonce(
    'farcaster', audience, a.publicKey, a.challenge
  ));

  for (const args of [
    ['hypersnap', audience, a.publicKey, a.challenge],
    ['farcaster', 'https://example.com/', a.publicKey, a.challenge],
    ['farcaster', audience, b.publicKey, a.challenge],
    ['farcaster', audience, a.publicKey, b.challenge]
  ]) {
    assert.notEqual(nonce, await identityNonce(...args));
  }
});

test('malformed nonce inputs are rejected', async () => {
  const key = await createSessionKey();

  await assert.rejects(() =>
    identityNonce('farcaster', audience, 'invalid', key.challenge)
  );

  await assert.rejects(() =>
    identityNonce('farcaster', audience, key.publicKey, 'invalid')
  );
});
