import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

async function load(path) {
  const source = readFileSync(
    new URL(path, import.meta.url), 'utf8'
  );

  let { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext
    }
  });

  outputText = outputText.replace(
    "'@noble/hashes/blake3'",
    JSON.stringify(
      import.meta.resolve('@noble/hashes/blake3')
    )
  );

  return import(
    'data:text/javascript;base64,' +
    Buffer.from(outputText).toString('base64')
  );
}

const {
  hashMessageData,
  signMessageEnvelope
} = await load('../src/protocol/signedEnvelope.ts');

const { createPostingKey } =
  await load('../src/auth/postingKey.ts');

const { encodeLikeMessageData } =
  await load('../src/protocol/reactionMessage.ts');

const data = encodeLikeMessageData({
  fid: '42',
  targetFid: '7',
  targetHash: '0x' + 'ab'.repeat(20),
  operation: 'add',
  timestamp: 100
});

const hex = bytes => Buffer.from(bytes).toString('hex');

function decodeEnvelope(bytes) {
  let offset = 0;
  const fields = new Map();

  function readVarint() {
    let value = 0;
    let multiplier = 1;

    for (let i = 0; i < 5; i++) {
      assert.ok(offset < bytes.length);
      const byte = bytes[offset++];
      value += (byte & 127) * multiplier;
      if (!(byte & 128)) return value;
      multiplier *= 128;
    }

    throw new Error('Invalid varint');
  }

  while (offset < bytes.length) {
    const tag = readVarint();
    const field = Math.floor(tag / 8);
    const wire = tag % 8;

    assert.equal(fields.has(field), false);

    if (wire === 0) {
      fields.set(field, readVarint());
    } else if (wire === 2) {
      const length = readVarint();
      assert.ok(offset + length <= bytes.length);
      fields.set(field, bytes.slice(offset, offset + length));
      offset += length;
    } else {
      throw new Error('Unexpected wire type');
    }
  }

  return fields;
}

test('BLAKE3 matches published abc test vector', () => {
  assert.equal(
    hex(hashMessageData(new TextEncoder().encode('abc'))),
    '6437b3ac38465133ffb63b75273a8db548c55846'
  );
});

test('hash is exactly twenty bytes', () => {
  assert.equal(hashMessageData(data).byteLength, 20);
});

test('hash changes when message data changes', () => {
  const changed = new Uint8Array(data);
  changed[1] ^= 1;

  assert.notEqual(
    hex(hashMessageData(data)),
    hex(hashMessageData(changed))
  );
});

test('invalid message data is rejected', () => {
  for (const input of [
    null,
    'message',
    new Uint8Array(0),
    new Uint8Array(4097)
  ]) {
    assert.throws(
      () => hashMessageData(input),
      /message data/
    );
  }
});

test('signed envelope contains exact protocol fields', async () => {
  const key = await createPostingKey();
  const result = await signMessageEnvelope(data, key);
  const fields = decodeEnvelope(result.bytes);

  assert.deepEqual([...fields.keys()], [1,2,3,4,5,6,7]);
  assert.deepEqual(fields.get(1), data);
  assert.equal(hex(fields.get(2)), result.hash.slice(2));
  assert.equal(fields.get(3), 1);
  assert.equal(fields.get(4).length, 64);
  assert.equal(fields.get(5), 1);
  assert.equal(hex(fields.get(6)), key.publicKey.slice(2));
  assert.deepEqual(fields.get(7), data);

  key.dispose();
});

test('envelope signature independently verifies', async () => {
  const key = await createPostingKey();
  const result = await signMessageEnvelope(data, key);
  const fields = decodeEnvelope(result.bytes);

  const publicKey = await crypto.subtle.importKey(
    'raw', fields.get(6), 'Ed25519', false, ['verify']
  );

  assert.equal(
    await crypto.subtle.verify(
      'Ed25519',
      publicKey,
      fields.get(4),
      fields.get(2)
    ),
    true
  );

  key.dispose();
});

test('disposed posting key cannot sign', async () => {
  const key = await createPostingKey();
  key.dispose();

  await assert.rejects(
    signMessageEnvelope(data, key),
    /disposed/
  );
});

test('invalid public key is rejected', async () => {
  await assert.rejects(
    signMessageEnvelope(data, {
      publicKey: '0x1234',
      disposed: false
    }),
    /public key/
  );
});

test('incorrect signature length is rejected', async () => {
  const key = await createPostingKey();

  await assert.rejects(
    signMessageEnvelope(data, {
      publicKey: key.publicKey,
      disposed: false,
      signDigest: async () => new Uint8Array(63)
    }),
    /signature/
  );

  key.dispose();
});

test('signature from another key is rejected', async () => {
  const a = await createPostingKey();
  const b = await createPostingKey();

  await assert.rejects(
    signMessageEnvelope(data, {
      publicKey: a.publicKey,
      disposed: false,
      signDigest: digest => b.signDigest(digest)
    }),
    /verification failed/
  );

  a.dispose();
  b.dispose();
});

test('caller mutation cannot change signed snapshot', async () => {
  const key = await createPostingKey();
  const input = new Uint8Array(data);

  const pending = signMessageEnvelope(input, key);
  input.fill(0);

  const result = await pending;
  const fields = decodeEnvelope(result.bytes);

  assert.deepEqual(fields.get(1), data);
  assert.deepEqual(fields.get(7), data);

  key.dispose();
});

test('identical messages and key produce identical envelopes', async () => {
  const key = await createPostingKey();

  const a = await signMessageEnvelope(data, key);
  const b = await signMessageEnvelope(data, key);

  assert.equal(a.hash, b.hash);
  assert.deepEqual(a.bytes, b.bytes);

  key.dispose();
});
