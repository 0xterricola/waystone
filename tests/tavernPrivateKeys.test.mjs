import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  entryPoints: ['src/tavern/privateKeys.ts'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
  logLevel: 'silent'
});

const {
  createPrivateSessionKeys,
  privateKeyTranscript,
  importEncryptionPublicKey
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

async function participant(
  network = 'hypersnap',
  fid = '21024'
) {
  const controller = new AbortController();

  const keys = await createPrivateSessionKeys(
    controller.signal
  );

  return {
    controller,
    keys,
    binding: Object.freeze({
      network,
      fid,
      joinId: Buffer.from(
        crypto.getRandomValues(new Uint8Array(32))
      ).toString('hex'),
      credentialDigest: Buffer.from(
        crypto.getRandomValues(new Uint8Array(32))
      ).toString('hex'),
      encryptionPublicKey: keys.publicKey
    })
  };
}

async function encrypt(key) {
  const iv = crypto.getRandomValues(
    new Uint8Array(12)
  );

  const plaintext = new TextEncoder().encode(
    'Private traveler conversation'
  );

  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, tagLength: 128 },
    key,
    plaintext
  );

  return { iv, plaintext, ciphertext };
}

async function decrypt(key, packet) {
  return new Uint8Array(
    await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: packet.iv,
        tagLength: 128
      },
      key,
      packet.ciphertext
    )
  );
}

test('Independent sessions derive interoperable directional keys', async () => {
  const a = await participant();
  const b = await participant('hypersnap', '21025');

  const send = await a.keys.derive(
    a.binding, b.binding, 'send'
  );

  const receive = await b.keys.derive(
    b.binding, a.binding, 'receive'
  );

  assert.equal(send.extractable, false);
  assert.equal(receive.extractable, false);
  assert.equal(send.algorithm.length, 256);

  assert.deepEqual(send.usages, ['encrypt']);
  assert.deepEqual(receive.usages, ['decrypt']);

  const packet = await encrypt(send);

  assert.deepEqual(
    await decrypt(receive, packet),
    packet.plaintext
  );

  await assert.rejects(() =>
    crypto.subtle.exportKey('raw', send)
  );

  a.keys.dispose();
  b.keys.dispose();
});

test('Reverse direction derives a different encryption key', async () => {
  const a = await participant();
  const b = await participant('hypersnap', '21025');

  const send = await a.keys.derive(
    a.binding, b.binding, 'send'
  );

  const wrongDirection = await a.keys.derive(
    a.binding, b.binding, 'receive'
  );

  await assert.rejects(async () =>
    decrypt(wrongDirection, await encrypt(send))
  );

  a.keys.dispose();
  b.keys.dispose();
});

test('Unrelated traveler cannot decrypt private conversation', async () => {
  const a = await participant();
  const b = await participant('hypersnap', '21025');
  const c = await participant('hypersnap', '21026');

  const send = await a.keys.derive(
    a.binding, b.binding, 'send'
  );

  const wrongRecipient = await c.keys.derive(
    c.binding, a.binding, 'receive'
  );

  await assert.rejects(async () =>
    decrypt(wrongRecipient, await encrypt(send))
  );

  for (const p of [a, b, c]) p.keys.dispose();
});

test('Network identity is cryptographically bound', async () => {
  const a = await participant();
  const b = await participant('hypersnap', '21025');

  const send = await a.keys.derive(
    a.binding, b.binding, 'send'
  );

  const wrongNetwork = await b.keys.derive(
    b.binding,
    { ...a.binding, network: 'farcaster' },
    'receive'
  );

  await assert.rejects(async () =>
    decrypt(wrongNetwork, await encrypt(send))
  );

  a.keys.dispose();
  b.keys.dispose();
});

test('Session and credential changes invalidate key agreement', async () => {
  const a = await participant();
  const b = await participant('hypersnap', '21025');

  const send = await a.keys.derive(
    a.binding, b.binding, 'send'
  );

  const packet = await encrypt(send);

  for (const altered of [
    { ...a.binding, joinId: 'ff'.repeat(32) },
    {
      ...a.binding,
      credentialDigest: 'ee'.repeat(32)
    },
    { ...a.binding, fid: '42' }
  ]) {
    const receive = await b.keys.derive(
      b.binding, altered, 'receive'
    );

    await assert.rejects(() =>
      decrypt(receive, packet)
    );
  }

  a.keys.dispose();
  b.keys.dispose();
});

test('Re-entering Tavern generates independent encryption keys', async () => {
  const a = await participant();
  const b = await participant();

  assert.notEqual(a.keys.publicKey, b.keys.publicKey);

  a.keys.dispose();
  b.keys.dispose();
});

test('Malformed and invalid curve points are rejected', async () => {
  for (const value of [
    '',
    '04' + '00'.repeat(64),
    '02' + 'aa'.repeat(32),
    '04' + 'zz'.repeat(64),
    '04' + 'aa'.repeat(65)
  ]) {
    await assert.rejects(() =>
      importEncryptionPublicKey(value)
    );
  }
});

test('Self-targeting and local key substitution are rejected', async () => {
  const a = await participant();
  const b = await participant('hypersnap', '21025');

  assert.throws(() =>
    privateKeyTranscript(a.binding, a.binding)
  );

  assert.throws(() =>
    privateKeyTranscript(
      a.binding,
      {
        ...b.binding,
        encryptionPublicKey: a.keys.publicKey
      }
    )
  );

  await assert.rejects(() =>
    a.keys.derive(b.binding, a.binding, 'send')
  );

  a.keys.dispose();
  b.keys.dispose();
});

test('Disposed and aborted sessions cannot derive new keys', async () => {
  const a = await participant();
  const b = await participant('hypersnap', '21025');

  a.keys.dispose();
  b.controller.abort();

  assert.equal(a.keys.isActive(), false);
  assert.equal(b.keys.isActive(), false);

  await assert.rejects(() =>
    a.keys.derive(a.binding, b.binding, 'send')
  );

  await assert.rejects(() =>
    b.keys.derive(b.binding, a.binding, 'receive')
  );

  await assert.rejects(() =>
    createPrivateSessionKeys(b.controller.signal)
  );
});

test('AES-GCM rejects modified ciphertext', async () => {
  const a = await participant();
  const b = await participant('hypersnap', '21025');

  const send = await a.keys.derive(
    a.binding, b.binding, 'send'
  );

  const receive = await b.keys.derive(
    b.binding, a.binding, 'receive'
  );

  const packet = await encrypt(send);

  new Uint8Array(packet.ciphertext)[0] ^= 1;

  await assert.rejects(() =>
    decrypt(receive, packet)
  );

  a.keys.dispose();
  b.keys.dispose();
});
