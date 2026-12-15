import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/protocol/keyMessage.ts', import.meta.url),
  'utf8'
);

const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext
  }
});

const {
  encodeReactionKeyAdd,
  encodeReactionKeySelfRemove
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const input = {
  fid: '42',
  publicKey: '0x' + 'ab'.repeat(32),
  timestamp: 100,
  deadline: 200,
  nonce: 7,
  custodySignature: '0x' + 'cd'.repeat(65),
  metadata: '0x' + 'ef'.repeat(288)
};

function decode(bytes) {
  let offset = 0;
  const fields = new Map();

  function varint() {
    let value = 0n;

    for (let i = 0; i < 10; i++) {
      assert.ok(offset < bytes.length);
      const b = bytes[offset++];

      value |= BigInt(b & 127) << BigInt(i * 7);

      if (!(b & 128)) return value;
    }

    throw new Error('Invalid varint');
  }

  while (offset < bytes.length) {
    const tag = Number(varint());
    const field = Math.floor(tag / 8);
    const wire = tag % 8;

    assert.equal(fields.has(field), false);

    if (wire === 0) {
      fields.set(field, varint());
    } else if (wire === 2) {
      const size = Number(varint());
      assert.ok(offset + size <= bytes.length);

      fields.set(
        field, bytes.slice(offset, offset + size)
      );

      offset += size;
    } else {
      throw new Error('Unexpected wire type');
    }
  }

  return fields;
}

test('registration uses exact protocol fields', () => {
  const fields = decode(encodeReactionKeyAdd(input));

  assert.deepEqual(
    [...fields.keys()], [1, 2, 3, 4, 19]
  );

  assert.equal(fields.get(1), 16n);
  assert.equal(fields.get(2), 42n);
  assert.equal(fields.get(3), 100n);
  assert.equal(fields.get(4), 1n);

  const body = decode(fields.get(19));

  assert.deepEqual(
    [...body.keys()], [1,2,3,4,5,6,7,9,10]
  );

  assert.equal(body.get(1).length, 32);
  assert.equal(body.get(2), 1n);
  assert.equal(body.get(3).length, 65);
  assert.equal(body.get(4), 200n);
  assert.equal(body.get(5), 7n);
  assert.equal(body.get(6).length, 288);
  assert.equal(body.get(7), 1n);
  assert.deepEqual([...body.get(9)], [1, 2, 3, 4, 5, 6]);
  assert.equal(body.get(10), 3600n);
});

test('self-revocation uses exact protocol fields', () => {
  const fields = decode(
    encodeReactionKeySelfRemove(input)
  );

  assert.equal(fields.get(1), 17n);

  const body = decode(fields.get(20));

  assert.deepEqual([...body.keys()], [1,3,4,5]);
  assert.equal(body.get(1).length, 32);
  assert.equal(body.get(3), 2n);
  assert.equal(body.get(4), 200n);
  assert.equal(body.get(5), 7n);
  assert.equal(body.has(2), false);
});

test('self-removal matches independent manual fixture', () => {
  assert.equal(
    Buffer.from(
      encodeReactionKeySelfRemove(input)
    ).toString('hex'),
    '0811102a18642001a201290a20' +
      'ab'.repeat(32) +
      '180220c8012807'
  );
});

test('both encoders preserve uint64 FIDs', () => {
  for (const fid of [
    '4294967296',
    '18446744073709551615'
  ]) {
    for (const encode of [
      encodeReactionKeyAdd,
      encodeReactionKeySelfRemove
    ]) {
      assert.equal(
        decode(encode({ ...input, fid })).get(2),
        BigInt(fid)
      );
    }
  }
});

test('invalid FIDs fail closed', () => {
  for (const fid of [
    '', '0', '-1', '01', 42,
    '18446744073709551616'
  ]) {
    assert.throws(
      () => encodeReactionKeyAdd({ ...input, fid }),
      /FID/
    );
  }
});

test('invalid public keys fail closed', () => {
  for (const publicKey of [
    '0x1234',
    '0x' + 'ab'.repeat(33),
    '0x' + 'zz'.repeat(32)
  ]) {
    assert.throws(
      () => encodeReactionKeyAdd({
        ...input, publicKey
      }),
      /public key/
    );
  }
});

test('invalid custody signature lengths are rejected', () => {
  for (const length of [0, 64, 66]) {
    assert.throws(
      () => encodeReactionKeyAdd({
        ...input,
        custodySignature: '0x' + 'ab'.repeat(length)
      }),
      /custody signature/
    );
  }
});

test('noncanonical metadata lengths are rejected', () => {
  for (const length of [0, 287, 289]) {
    assert.throws(
      () => encodeReactionKeyAdd({
        ...input,
        metadata: '0x' + 'ab'.repeat(length)
      }),
      /metadata/
    );
  }
});

test('invalid nonces fail closed for both operations', () => {
  for (const nonce of [
    0, -1, NaN, 1.5, 4294967296
  ]) {
    for (const encode of [
      encodeReactionKeyAdd,
      encodeReactionKeySelfRemove
    ]) {
      assert.throws(
        () => encode({ ...input, nonce }),
        /nonce/
      );
    }
  }
});

test('expired deadlines fail closed', () => {
  for (const deadline of [99, 100]) {
    for (const encode of [
      encodeReactionKeyAdd,
      encodeReactionKeySelfRemove
    ]) {
      assert.throws(
        () => encode({ ...input, deadline }),
        /expired/
      );
    }
  }
});

test('invalid timestamps are rejected', () => {
  for (const timestamp of [
    0, -1, NaN, Infinity, 1.5, 4294967296
  ]) {
    assert.throws(
      () => encodeReactionKeyAdd({
        ...input, timestamp
      }),
      /timestamp/
    );
  }
});

test('caller cannot broaden registration scopes or TTL', () => {
  const fields = decode(
    encodeReactionKeyAdd({
      ...input,
      scopes: [1, 2, 3, 4, 5, 6, 11, 14, 16],
      ttl: 7776000
    })
  );

  const body = decode(fields.get(19));

  assert.deepEqual([...body.get(9)], [1, 2, 3, 4, 5, 6]);
  assert.equal(body.get(10), 3600n);
});


test('caller cannot downgrade or replace fixed registration scopes', () => {
  const expected = encodeReactionKeyAdd(input);

  for (const scopes of [
    [],
    [1, 2, 3, 4],
    [5, 6],
    [16, 17],
    null
  ]) {
    assert.deepEqual(
      encodeReactionKeyAdd({
        ...input,
        scopes
      }),
      expected
    );
  }
});
