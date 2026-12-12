import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/auth/postingKey.ts', import.meta.url),
  'utf8'
);

const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext
  }
});

const { createPostingKey } = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

test('posting keys have valid public keys', async () => {
  const key = await createPostingKey();

  assert.match(key.publicKey, /^0x[0-9a-f]{64}$/);
  assert.equal(key.disposed, false);
  key.dispose();
});

test('independent keys are unique', async () => {
  const a = await createPostingKey();
  const b = await createPostingKey();

  assert.notEqual(a.publicKey, b.publicKey);
  a.dispose();
  b.dispose();
});

test('private key is not exposed by the interface', async () => {
  const key = await createPostingKey();

  assert.equal(key.privateKey, undefined);
  assert.equal(Object.isFrozen(key), true);
  key.dispose();
});

test('valid digest produces verifiable signature', async () => {
  const key = await createPostingKey();
  const digest = webcrypto.getRandomValues(new Uint8Array(20));

  const publicKey = await webcrypto.subtle.importKey(
    'raw',
    Buffer.from(key.publicKey.slice(2), 'hex'),
    'Ed25519',
    false,
    ['verify']
  );

  const signature = await key.signDigest(digest);

  assert.equal(signature.byteLength, 64);

  assert.equal(
    await webcrypto.subtle.verify(
      'Ed25519', publicKey, signature, digest
    ),
    true
  );

  digest[0] ^= 1;

  assert.equal(
    await webcrypto.subtle.verify(
      'Ed25519', publicKey, signature, digest
    ),
    false
  );

  key.dispose();
});

test('invalid digest lengths are rejected', async () => {
  const key = await createPostingKey();

  for (const length of [0, 19, 21, 32, 64]) {
    await assert.rejects(
      key.signDigest(new Uint8Array(length)),
      /20-byte/
    );
  }

  await assert.rejects(key.signDigest(null), /20-byte/);
  key.dispose();
});

test('disposal prevents subsequent signing', async () => {
  const key = await createPostingKey();
  key.dispose();

  assert.equal(key.disposed, true);

  await assert.rejects(
    key.signDigest(new Uint8Array(20)),
    /disposed/
  );
});

test('disposal is idempotent', async () => {
  const key = await createPostingKey();

  key.dispose();
  key.dispose();

  assert.equal(key.disposed, true);
});

test('disposal invalidates pending signature', async () => {
  const key = await createPostingKey();
  const pending = key.signDigest(new Uint8Array(20));

  key.dispose();

  await assert.rejects(pending, /disposed/);
});
