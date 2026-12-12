import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/protocol/reactionMessage.ts', import.meta.url),
  'utf8'
);

const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext
  }
});

const {
  encodeLikeMessageData,
  farcasterTimestamp
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const intent = {
  fid: '42',
  targetFid: '7',
  targetHash: '0x' + 'ab'.repeat(20),
  operation: 'add',
  timestamp: 100
};

const hex = value => Buffer.from(value).toString('hex');

const encode = changes =>
  encodeLikeMessageData({ ...intent, ...changes });

test('like add matches manually derived protobuf fixture', () => {
  assert.equal(
    hex(encode({})),
    '0803102a186420013a1c0801121808071214' +
      'ab'.repeat(20)
  );
});

test('like remove matches manually derived protobuf fixture', () => {
  assert.equal(
    hex(encode({ operation: 'remove' })),
    '0804102a186420013a1c0801121808071214' +
      'ab'.repeat(20)
  );
});

test('native Hypersnap actor FID preserves all bits', () => {
  assert.equal(
    hex(encode({ fid: '4294967296' })),
    '0803108080808010186420013a1c0801121808071214' +
      'ab'.repeat(20)
  );
});

test('native Hypersnap target FID preserves all bits', () => {
  assert.equal(
    hex(encode({ targetFid: '4294967296' })),
    '0803102a186420013a200801121c0880808080101214' +
      'ab'.repeat(20)
  );
});

test('maximum uint64 actor FID is encoded exactly', () => {
  assert.equal(
    hex(encode({ fid: '18446744073709551615' })),
    '080310' + 'ff'.repeat(9) + '01' +
      '186420013a1c0801121808071214' +
      'ab'.repeat(20)
  );
});

test('invalid actor and target FIDs fail closed', () => {
  for (const fid of [
    '', '0', '-1', '01', '1.5', '1e3',
    '18446744073709551616', 42, null
  ]) {
    assert.throws(() => encode({ fid }), /FID/);
    assert.throws(() => encode({ targetFid: fid }), /FID/);
  }
});

test('invalid cast hashes fail closed', () => {
  for (const targetHash of [
    '', '0x', 'ab'.repeat(20),
    '0x' + 'ab'.repeat(19),
    '0x' + 'ab'.repeat(21),
    '0x' + 'zz'.repeat(20), null
  ]) {
    assert.throws(() => encode({ targetHash }), /hash/);
  }
});

test('unsupported operations fail closed', () => {
  for (const operation of ['recast', 'cast', '', null]) {
    assert.throws(() => encode({ operation }), /operation/);
  }
});

test('invalid timestamps fail closed', () => {
  for (const timestamp of [
    0, -1, 1.5, Infinity, NaN,
    4294967296, '100'
  ]) {
    assert.throws(() => encode({ timestamp }), /timestamp/);
  }
});

test('maximum uint32 timestamp is accepted', () => {
  assert.match(
    hex(encode({ timestamp: 4294967295 })),
    /^0803102a18ffffffff0f2001/
  );
});

test('Farcaster epoch conversion is exact', () => {
  assert.equal(
    farcasterTimestamp(1609459300999),
    100
  );

  assert.throws(
    () => farcasterTimestamp(1609459200000),
    /timestamp/
  );

  assert.throws(
    () => farcasterTimestamp(NaN),
    /timestamp/
  );
});

test('identical intents produce identical independent buffers', () => {
  const a = encode({});
  const b = encode({});

  assert.deepEqual(a, b);
  assert.notEqual(a, b);

  a[0] = 0;
  assert.equal(b[0], 8);
});
