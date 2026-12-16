import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/tavern/privateKeys.ts';
      export * from './src/tavern/privateCipher.ts';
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
  createPrivateSessionKeys,
  createPrivateCipher,
  MAX_PRIVATE_MESSAGE_SEQUENCE
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;

async function participant(t, fid) {
  const controller = new AbortController();

  const keys = await createPrivateSessionKeys(
    controller.signal
  );

  let time = now;

  const cipher = createPrivateCipher(
    keys,
    controller.signal,
    () => time
  );

  t.after(() => {
    controller.abort();
    cipher.close();
  });

  return {
    controller,
    keys,
    cipher,
    setTime: value => { time = value; },
    binding: Object.freeze({
      network: 'hypersnap',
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

function header(a, b, sequence = 0) {
  return {
    sender: a.binding,
    recipient: b.binding,
    sequence,
    issuedAt: now,
    expiresAt: now + 60000
  };
}

test('Private messages round-trip in both directions', async t => {
  const a = await participant(t, '21024');
  const b = await participant(t, '21025');

  const text = 'Private traveler conversation';

  const packet = await a.cipher.encrypt(
    header(a, b),
    text
  );

  assert.equal(
    await b.cipher.decrypt(packet),
    text
  );

  assert.equal(
    JSON.stringify(packet).includes(text),
    false
  );

  const reply = await b.cipher.encrypt(
    header(b, a),
    'Private reply'
  );

  assert.equal(
    await a.cipher.decrypt(reply),
    'Private reply'
  );
});

test('Third parties cannot decrypt private payloads', async t => {
  const a = await participant(t, '21024');
  const b = await participant(t, '21025');
  const c = await participant(t, '21026');

  const packet = await a.cipher.encrypt(
    header(a, b),
    'Secret message'
  );

  await assert.rejects(() =>
    c.cipher.decrypt(packet)
  );

  await assert.rejects(() =>
    c.cipher.decrypt({
      ...packet,
      recipient: c.binding
    })
  );
});

test('Ciphertext and associated data are authenticated', async t => {
  const a = await participant(t, '21024');
  const b = await participant(t, '21025');

  const packet = await a.cipher.encrypt(
    header(a, b),
    'Authenticated message'
  );

  const ciphertext =
    (packet.ciphertext[0] === '0' ? '1' : '0') +
    packet.ciphertext.slice(1);

  for (const changes of [
    { ciphertext },
    { sequence: 1 },
    { issuedAt: now + 1 },
    { expiresAt: now + 59999 },
    {
      sender: {
        ...a.binding,
        network: 'farcaster'
      }
    },
    {
      sender: {
        ...a.binding,
        joinId: 'aa'.repeat(32)
      }
    },
    {
      recipient: {
        ...b.binding,
        credentialDigest: 'bb'.repeat(32)
      }
    }
  ]) {
    await assert.rejects(() =>
      b.cipher.decrypt({
        ...packet,
        ...changes
      })
    );
  }
});

test('Encryption sequences cannot be reused', async t => {
  const a = await participant(t, '21024');
  const b = await participant(t, '21025');

  await a.cipher.encrypt(
    header(a, b),
    'First message'
  );

  await assert.rejects(() =>
    a.cipher.encrypt(
      header(a, b),
      'Second message'
    )
  );

  const next = await a.cipher.encrypt(
    header(a, b, 1),
    'Next message'
  );

  assert.equal(
    await b.cipher.decrypt(next),
    'Next message'
  );
});

test('Concurrent encryption cannot reserve the same nonce', async t => {
  const a = await participant(t, '21024');
  const b = await participant(t, '21025');

  const results = await Promise.allSettled([
    a.cipher.encrypt(
      header(a, b),
      'First'
    ),
    a.cipher.encrypt(
      header(a, b),
      'Second'
    )
  ]);

  assert.equal(
    results.filter(r => r.status === 'fulfilled').length,
    1
  );

  assert.equal(
    results.filter(r => r.status === 'rejected').length,
    1
  );
});

test('Failed encryption permanently consumes its sequence', async t => {
  const a = await participant(t, '21024');
  const b = await participant(t, '21025');

  const invalid = {
    ...header(a, b),
    recipient: {
      ...b.binding,
      encryptionPublicKey: '04' + '00'.repeat(64)
    }
  };

  await assert.rejects(() =>
    a.cipher.encrypt(invalid, 'Failed encryption')
  );

  await assert.rejects(() =>
    a.cipher.encrypt(header(a, b), 'Nonce reuse')
  );

  assert.notEqual(
    await a.cipher.encrypt(
      header(a, b, 1),
      'Fresh sequence'
    ),
    null
  );
});

test('A keypair cannot initialize multiple cipher owners', async t => {
  const a = await participant(t, '21024');

  assert.throws(() =>
    createPrivateCipher(
      a.keys,
      a.controller.signal,
      () => now
    )
  );
});

test('Expired and oversized private messages fail', async t => {
  const a = await participant(t, '21024');
  const b = await participant(t, '21025');

  for (const text of [
    '',
    'x'.repeat(1025),
    '😀'.repeat(257),
    'unsafe\u202e'
  ]) {
    await assert.rejects(() =>
      a.cipher.encrypt(header(a, b), text)
    );
  }

  await assert.rejects(() =>
    a.cipher.encrypt(
      header(a, b, MAX_PRIVATE_MESSAGE_SEQUENCE + 1),
      'Sequence exhausted'
    )
  );

  const packet = await a.cipher.encrypt(
    header(a, b),
    'Expiring message'
  );

  b.setTime(now + 60000);

  await assert.rejects(() =>
    b.cipher.decrypt(packet)
  );
});

test('Maximum supported UTF-8 payload decrypts exactly', async t => {
  const a = await participant(t, '21024');
  const b = await participant(t, '21025');

  const text = '😀'.repeat(256);

  const packet = await a.cipher.encrypt(
    header(a, b),
    text
  );

  assert.equal(packet.ciphertext.length, 2080);

  assert.equal(
    await b.cipher.decrypt(packet),
    text
  );
});

test('Message bindings are snapshotted before asynchronous encryption', async t => {
  const a = await participant(t, '21024');
  const b = await participant(t, '21025');

  const mutable = {
    ...header(a, b),
    sender: {...a.binding},
    recipient: {...b.binding}
  };

  const pending = a.cipher.encrypt(
    mutable,
    'Stable message'
  );

  mutable.sequence = 42;
  mutable.recipient.fid = '99';

  const packet = await pending;

  assert.equal(packet.sequence, 0);
  assert.equal(packet.recipient.fid, '21025');

  assert.equal(
    await b.cipher.decrypt(packet),
    'Stable message'
  );
});

test('Closed and aborted cipher sessions reject messages', async t => {
  const a = await participant(t, '21024');
  const b = await participant(t, '21025');

  const packet = await a.cipher.encrypt(
    header(a, b),
    'Private message'
  );

  b.controller.abort();

  await assert.rejects(() =>
    b.cipher.decrypt(packet)
  );

  a.cipher.close();

  await assert.rejects(() =>
    a.cipher.encrypt(
      header(a, b, 1),
      'Closed session'
    )
  );
});
