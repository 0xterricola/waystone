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
  encodeReplyMessageData,
  validateReplyText,
  MAX_REPLY_BYTES
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const intent = Object.freeze({
  fid: '1',
  parentFid: '2',
  parentHash: '0x' + 'ab'.repeat(20),
  text: 'hi',
  timestamp: 1
});

const encode = changes =>
  encodeReplyMessageData({ ...intent, ...changes });

function varint(data, offset) {
  let result = 0n;
  let shift = 0n;

  while (offset < data.length) {
    const byte = data[offset++];

    result |= BigInt(byte & 127) << shift;

    if (!(byte & 128)) {
      return [result, offset];
    }

    shift += 7n;

    if (shift > 63n) {
      throw new Error('Invalid test varint');
    }
  }

  throw new Error('Truncated test varint');
}

function decode(data) {
  let offset = 0;
  const fields = new Map();

  while (offset < data.length) {
    let tag;

    [tag, offset] = varint(data, offset);

    const field = Number(tag >> 3n);
    const wire = Number(tag & 7n);

    assert.equal(fields.has(field), false);

    let value;

    [value, offset] = varint(data, offset);

    if (wire === 0) {
      fields.set(field, value);
    } else if (wire === 2) {
      const end = offset + Number(value);

      assert.ok(end <= data.length);

      fields.set(field, data.slice(offset, end));
      offset = end;
    } else {
      throw new Error('Unexpected wire type');
    }
  }

  return fields;
}

test('reply matches manually derived protobuf fixture', () => {
  const expected =
    '08011001180120012a1e' +
    '1a1808021214' +
    'ab'.repeat(20) +
    '22026869';

  assert.equal(
    Buffer.from(encode()).toString('hex'),
    expected
  );
});

test('reply has exact message and parent fields', () => {
  const message = decode(encode());

  assert.deepEqual(
    [...message.keys()],
    [1, 2, 3, 4, 5]
  );

  assert.equal(message.get(1), 1n);
  assert.equal(message.get(2), 1n);
  assert.equal(message.get(3), 1n);
  assert.equal(message.get(4), 1n);

  const body = decode(message.get(5));

  assert.deepEqual([...body.keys()], [3, 4]);

  const parent = decode(body.get(3));

  assert.deepEqual([...parent.keys()], [1, 2]);
  assert.equal(parent.get(1), 2n);

  assert.equal(
    Buffer.from(parent.get(2)).toString('hex'),
    'ab'.repeat(20)
  );
});

test('maximum uint64 actor and parent FIDs remain exact', () => {
  const maximum = '18446744073709551615';

  const message = decode(encode({
    fid: maximum,
    parentFid: maximum
  }));

  assert.equal(message.get(2), BigInt(maximum));

  const parent = decode(
    decode(message.get(5)).get(3)
  );

  assert.equal(parent.get(1), BigInt(maximum));
});

test('native Hypersnap identifiers retain precision', () => {
  const message = decode(encode({
    fid: '4294967296',
    parentFid: '9007199254740993'
  }));

  assert.equal(message.get(2), 4294967296n);

  const parent = decode(
    decode(message.get(5)).get(3)
  );

  assert.equal(parent.get(1), 9007199254740993n);
});

test('invalid actor FIDs fail closed', () => {
  for (const fid of [
    '', '0', '-1', '01', '1.5', '1e3',
    '18446744073709551616', 1, null, undefined
  ]) {
    assert.throws(() => encode({ fid }));
  }
});

test('invalid parent FIDs fail closed', () => {
  for (const parentFid of [
    '', '0', '-1', '01',
    '18446744073709551616', 2, null, undefined
  ]) {
    assert.throws(() => encode({ parentFid }));
  }
});

test('parent hash must be exactly twenty bytes', () => {
  for (const parentHash of [
    '', '0x', 'ab'.repeat(20),
    '0x' + 'ab'.repeat(19),
    '0x' + 'ab'.repeat(21),
    '0x' + 'zz'.repeat(20),
    null, undefined
  ]) {
    assert.throws(() => encode({ parentHash }));
  }
});

test('reply cannot become a standalone cast', () => {
  assert.throws(() => encode({
    parentFid: undefined,
    parentHash: undefined
  }));
});

test('changing parent changes encoded reply', () => {
  assert.notDeepEqual(
    encode(),
    encode({ parentFid: '3' })
  );

  assert.notDeepEqual(
    encode(),
    encode({
      parentHash: '0x' + 'cd'.repeat(20)
    })
  );
});

test('empty and whitespace-only replies are rejected', () => {
  for (const text of [
    '', ' ', '\n\t', '\u00a0',
    null, undefined, 123
  ]) {
    assert.throws(() => encode({ text }));
  }
});

test('320 ASCII bytes are accepted', () => {
  assert.equal(MAX_REPLY_BYTES, 320);

  assert.equal(
    validateReplyText('a'.repeat(320)).length,
    320
  );

  assert.doesNotThrow(
    () => encode({ text: 'a'.repeat(320) })
  );
});

test('321 ASCII bytes are rejected', () => {
  assert.throws(
    () => encode({ text: 'a'.repeat(321) }),
    /320 UTF-8 bytes/
  );
});

test('multibyte Unicode uses UTF-8 byte length', () => {
  assert.equal(
    validateReplyText('é'.repeat(160)).length,
    320
  );

  assert.throws(
    () => encode({ text: 'é'.repeat(161) })
  );
});

test('emoji respect the UTF-8 byte boundary', () => {
  assert.equal(
    validateReplyText('🐈'.repeat(80)).length,
    320
  );

  assert.throws(
    () => encode({ text: '🐈'.repeat(81) })
  );
});

test('unpaired surrogate code units are rejected', () => {
  for (const text of [
    '\ud800', '\udc00',
    'a\ud800b', '\ud800\ud800'
  ]) {
    assert.throws(
      () => encode({ text }),
      /Invalid reply Unicode/
    );
  }
});

test('exact Unicode text and whitespace are preserved', () => {
  const text = '  Hola 👋\ne\u0301 / é / 日本語  ';

  const body = decode(
    decode(encode({ text })).get(5)
  );

  assert.equal(
    new TextDecoder().decode(body.get(4)),
    text
  );
});

test('invalid timestamps are rejected', () => {
  for (const timestamp of [
    0, -1, 1.5, 4294967296,
    NaN, Infinity, '1', null, undefined
  ]) {
    assert.throws(
      () => encode({ timestamp })
    );
  }
});

test('maximum uint32 timestamp remains exact', () => {
  const message = decode(
    encode({ timestamp: 4294967295 })
  );

  assert.equal(message.get(3), 4294967295n);
});

test('encoder returns independent deterministic buffers', () => {
  const first = encode();
  const second = encode();

  assert.deepEqual(first, second);

  first.fill(0);

  assert.deepEqual(second, encode());
  assert.notDeepEqual(first, second);
});
