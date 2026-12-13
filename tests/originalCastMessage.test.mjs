import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const { outputText } = ts.transpileModule(
  readFileSync(
    new URL('../src/protocol/replyMessage.ts', import.meta.url),
    'utf8'
  ),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext
    }
  }
);

const {
  encodeOriginalCastMessageData,
  encodeReplyMessageData
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const intent = Object.freeze({
  fid: '1',
  text: 'hi',
  timestamp: 1
});

const encode = changes =>
  encodeOriginalCastMessageData({
    ...intent,
    ...changes
  });

function decode(data) {
  let offset = 0;
  const fields = new Map();

  function varint() {
    let result = 0n;
    let shift = 0n;

    while (offset < data.length) {
      const byte = data[offset++];

      result |= BigInt(byte & 127) << shift;

      if (!(byte & 128)) return result;

      shift += 7n;

      if (shift > 63n) {
        throw new Error('Invalid varint');
      }
    }

    throw new Error('Truncated varint');
  }

  while (offset < data.length) {
    const tag = varint();
    const field = Number(tag >> 3n);
    const wire = Number(tag & 7n);

    assert.equal(fields.has(field), false);

    if (wire === 0) {
      fields.set(field, varint());
    } else if (wire === 2) {
      const length = Number(varint());
      const end = offset + length;

      assert.ok(end <= data.length);

      fields.set(field, data.slice(offset, end));
      offset = end;
    } else {
      throw new Error('Unexpected wire type');
    }
  }

  return fields;
}

test('original cast matches independent wire fixture', () => {
  assert.equal(
    Buffer.from(encode()).toString('hex'),
    '08011001180120012a0422026869'
  );
});

test('original cast uses exact message fields', () => {
  const fields = decode(encode());

  assert.deepEqual([...fields.keys()], [1, 2, 3, 4, 5]);
  assert.equal(fields.get(1), 1n);
  assert.equal(fields.get(2), 1n);
  assert.equal(fields.get(3), 1n);
  assert.equal(fields.get(4), 1n);
});

test('original cast body contains text and no parent', () => {
  const body = decode(decode(encode()).get(5));

  assert.deepEqual([...body.keys()], [4]);

  assert.equal(
    new TextDecoder().decode(body.get(4)),
    'hi'
  );
});

test('original cast rejects supplied parent fields', () => {
  for (const parent of [
    { parentFid: '2' },
    { parentHash: '0x' + 'ab'.repeat(20) },
    { parentCastId: {} },
    { parentUrl: 'https://example.com' },
    { parent: null },
    { parentFid: undefined }
  ]) {
    assert.throws(
      () => encode(parent),
      /cannot contain a parent/
    );
  }
});

test('original and reply encoders produce distinct messages', () => {
  const original = encode();

  const reply = encodeReplyMessageData({
    ...intent,
    parentFid: '2',
    parentHash: '0x' + 'ab'.repeat(20)
  });

  assert.notDeepEqual(original, reply);

  const body = decode(decode(reply).get(5));

  assert.deepEqual([...body.keys()], [3, 4]);
});

test('reply remains byte-for-byte compatible with A12', () => {
  const reply = encodeReplyMessageData({
    ...intent,
    parentFid: '2',
    parentHash: '0x' + 'ab'.repeat(20)
  });

  assert.equal(
    Buffer.from(reply).toString('hex'),
    '08011001180120012a1e1a1808021214' +
      'ab'.repeat(20) +
      '22026869'
  );
});

test('reply still requires explicit parent', () => {
  assert.throws(
    () => encodeReplyMessageData(intent)
  );
});

test('original cast preserves native and maximum uint64 FIDs', () => {
  for (const fid of [
    '4294967296',
    '9007199254740993',
    '18446744073709551615'
  ]) {
    assert.equal(
      decode(encode({ fid })).get(2),
      BigInt(fid)
    );
  }
});

test('original cast rejects invalid FIDs', () => {
  for (const fid of [
    '', '0', '-1', '01',
    '18446744073709551616',
    1, null, undefined
  ]) {
    assert.throws(() => encode({ fid }));
  }
});

test('original cast rejects empty and malformed text', () => {
  for (const text of [
    '', ' ', '\n\t', '\ud800', '\udc00',
    null, undefined, 123
  ]) {
    assert.throws(() => encode({ text }));
  }
});

test('original cast enforces 320 UTF-8 bytes', () => {
  assert.doesNotThrow(
    () => encode({ text: 'a'.repeat(320) })
  );

  assert.doesNotThrow(
    () => encode({ text: '🐈'.repeat(80) })
  );

  assert.throws(
    () => encode({ text: 'a'.repeat(321) })
  );

  assert.throws(
    () => encode({ text: '🐈'.repeat(81) })
  );
});

test('original cast preserves exact Unicode text', () => {
  const text = '  Hola 👋\ne\u0301 / é / 日本語  ';

  const body = decode(
    decode(encode({ text })).get(5)
  );

  assert.equal(
    new TextDecoder().decode(body.get(4)),
    text
  );
});

test('original cast validates uint32 timestamp', () => {
  for (const timestamp of [
    0, -1, 1.5, 4294967296,
    NaN, Infinity, '1', null
  ]) {
    assert.throws(() => encode({ timestamp }));
  }

  assert.equal(
    decode(encode({
      timestamp: 4294967295
    })).get(3),
    4294967295n
  );
});

test('original cast returns independent deterministic buffers', () => {
  const first = encode();
  const second = encode();

  assert.deepEqual(first, second);

  first.fill(0);

  assert.deepEqual(second, encode());
  assert.notDeepEqual(first, second);
});
