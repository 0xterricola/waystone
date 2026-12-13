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
  encodeCastRemoveMessageData,
  encodeOriginalCastMessageData
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const intent = Object.freeze({
  fid: '1',
  targetFid: '1',
  targetHash: '0x' + 'ab'.repeat(20),
  timestamp: 1
});

const encode = changes =>
  encodeCastRemoveMessageData({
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

test('cast removal matches independent wire fixture', () => {
  assert.equal(
    Buffer.from(encode()).toString('hex'),
    '080210011801200132160a14' +
      'ab'.repeat(20)
  );
});

test('cast removal uses exact message fields', () => {
  const fields = decode(encode());

  assert.deepEqual(
    [...fields.keys()],
    [1, 2, 3, 4, 6]
  );

  assert.equal(fields.get(1), 2n);
  assert.equal(fields.get(2), 1n);
  assert.equal(fields.get(3), 1n);
  assert.equal(fields.get(4), 1n);
});

test('removal body contains only the target hash', () => {
  const body = decode(decode(encode()).get(6));

  assert.deepEqual([...body.keys()], [1]);

  assert.equal(
    Buffer.from(body.get(1)).toString('hex'),
    'ab'.repeat(20)
  );
});

test('foreign cast ownership is rejected', () => {
  assert.throws(
    () => encode({ targetFid: '2' }),
    /Cannot remove another account/
  );
});

test('ownership must be explicitly supplied', () => {
  assert.throws(
    () => encode({ targetFid: undefined })
  );
});

test('native and maximum uint64 owners retain precision', () => {
  for (const fid of [
    '4294967296',
    '9007199254740993',
    '18446744073709551615'
  ]) {
    const fields = decode(encode({
      fid,
      targetFid: fid
    }));

    assert.equal(fields.get(2), BigInt(fid));
  }
});

test('invalid actor and owner FIDs fail closed', () => {
  for (const fid of [
    '', '0', '-1', '01',
    '18446744073709551616',
    1, null, undefined
  ]) {
    assert.throws(() => encode({ fid }));

    assert.throws(
      () => encode({ targetFid: fid })
    );
  }
});

test('target hash must be exactly twenty bytes', () => {
  for (const targetHash of [
    '', '0x',
    'ab'.repeat(20),
    '0x' + 'ab'.repeat(19),
    '0x' + 'ab'.repeat(21),
    '0x' + 'zz'.repeat(20),
    null, undefined
  ]) {
    assert.throws(() => encode({ targetHash }));
  }
});

test('changing removal target changes wire bytes', () => {
  assert.notDeepEqual(
    encode(),
    encode({
      targetHash: '0x' + 'cd'.repeat(20)
    })
  );
});

test('invalid removal timestamps fail closed', () => {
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

test('cast additions and removals have different wire types', () => {
  const add = decode(
    encodeOriginalCastMessageData({
      fid: '1',
      text: 'hello',
      timestamp: 1
    })
  );

  const remove = decode(encode());

  assert.equal(add.get(1), 1n);
  assert.equal(remove.get(1), 2n);

  assert.ok(add.has(5));
  assert.ok(!add.has(6));

  assert.ok(remove.has(6));
  assert.ok(!remove.has(5));
});

test('removal returns independent deterministic buffers', () => {
  const first = encode();
  const second = encode();

  assert.deepEqual(first, second);

  first.fill(0);

  assert.deepEqual(second, encode());
  assert.notDeepEqual(first, second);
});
