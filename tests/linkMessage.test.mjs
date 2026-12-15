import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { blake3 } from '@noble/hashes/blake3';
import ts from 'typescript';

const { outputText } = ts.transpileModule(
  readFileSync(
    new URL('../src/protocol/linkMessage.ts', import.meta.url),
    'utf8'
  ),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext
    }
  }
);

const { encodeFollowMessageData } = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const intent = Object.freeze({
  fid: '1',
  targetFid: '2',
  operation: 'add',
  timestamp: 1
});

const hex = value => Buffer.from(value).toString('hex');

test('exact LINK_ADD protobuf wire format', () => {
  assert.equal(
    hex(encodeFollowMessageData(intent)),
    '0805100118012001720a0a06666f6c6c6f771802'
  );
});

test('exact LINK_REMOVE protobuf wire format', () => {
  assert.equal(
    hex(encodeFollowMessageData({
      ...intent,
      operation: 'remove'
    })),
    '0806100118012001720a0a06666f6c6c6f771802'
  );
});

test('native Hypersnap target preserves uint64 precision', () => {
  assert.equal(
    hex(encodeFollowMessageData({
      ...intent,
      targetFid: '4294967296'
    })),
    '0805100118012001720e0a06666f6c6c6f77188080808010'
  );
});

test('maximum uint64 actor is encoded without precision loss', () => {
  assert.equal(
    hex(encodeFollowMessageData({
      ...intent,
      fid: '18446744073709551615'
    })),
    '080510' + 'ff'.repeat(9) +
    '0118012001720a0a06666f6c6c6f771802'
  );
});

test('maximum uint64 target is encoded without precision loss', () => {
  assert.equal(
    hex(encodeFollowMessageData({
      ...intent,
      targetFid: '18446744073709551615'
    })),
    '080510011801200172130a06666f6c6c6f7718' +
    'ff'.repeat(9) + '01'
  );
});

test('maximum uint32 timestamp is supported', () => {
  assert.equal(
    hex(encodeFollowMessageData({
      ...intent,
      timestamp: 4294967295
    })),
    '0805100118ffffffff0f2001720a0a06666f6c6c6f771802'
  );
});

// Historical messages observed identically on both
// confirmation nodes during A14.4.2.
const historical = [
  {
    fid: '6833',
    targetFid: '2',
    timestamp: 61144470,
    hash: '58c23eaf4f6e597bf3af44303a041afe9732971b'
  },
  {
    fid: '2',
    targetFid: '6833',
    timestamp: 103910601,
    hash: '20b879456fb8818d1328d68a318b39b53056657c'
  },
  {
    fid: '21024',
    targetFid: '2',
    timestamp: 87585137,
    hash: 'bf63441cfcbe6be56e5d204de5aaf77cba7098c7'
  },
  {
    fid: '6833',
    targetFid: '83',
    timestamp: 61144470,
    hash: '094e35891519c0e04791a6ba4d2eb63d17462f02'
  }
];

for (const fixture of historical) {
  test(
    `historical BLAKE3-160 parity ${fixture.fid} -> ${fixture.targetFid}`,
    () => {
      const encoded = encodeFollowMessageData({
        ...fixture,
        operation: 'add'
      });

      assert.equal(
        hex(blake3(encoded, { dkLen: 20 })),
        fixture.hash
      );
    }
  );
}

for (const field of ['fid', 'targetFid']) {
  for (const value of [
    '',
    '0',
    '-1',
    '01',
    '1.0',
    '1e3',
    ' 1',
    '1 ',
    '0x01',
    '18446744073709551616',
    1,
    1n,
    null,
    undefined
  ]) {
    test(
      `rejects invalid ${field}: ${typeof value} ${String(value)}`,
      () => {
        assert.throws(() =>
          encodeFollowMessageData({
            ...intent,
            [field]: value
          })
        );
      }
    );
  }
}

for (const timestamp of [
  0,
  -1,
  1.5,
  4294967296,
  Infinity,
  NaN,
  '1',
  null,
  undefined
]) {
  test(`rejects timestamp ${String(timestamp)}`, () => {
    assert.throws(() =>
      encodeFollowMessageData({
        ...intent,
        timestamp
      })
    );
  });
}

for (const operation of [
  'follow',
  'unfollow',
  'compact',
  '',
  5,
  null,
  undefined
]) {
  test(`rejects operation ${String(operation)}`, () => {
    assert.throws(() =>
      encodeFollowMessageData({
        ...intent,
        operation
      })
    );
  });
}

test('caller cannot override network or link type', () => {
  const encoded = encodeFollowMessageData({
    ...intent,
    network: 2,
    type: 'block',
    displayTimestamp: 123
  });

  assert.deepEqual(
    encoded,
    encodeFollowMessageData(intent)
  );
});

test('follow and unfollow produce distinct message hashes', () => {
  const add = encodeFollowMessageData(intent);

  const remove = encodeFollowMessageData({
    ...intent,
    operation: 'remove'
  });

  assert.notEqual(
    hex(blake3(add, { dkLen: 20 })),
    hex(blake3(remove, { dkLen: 20 }))
  );
});

test('encoding is deterministic and does not mutate intent', () => {
  const first = encodeFollowMessageData(intent);
  const second = encodeFollowMessageData(intent);

  assert.deepEqual(first, second);
  assert.notEqual(first, second);

  assert.deepEqual(intent, {
    fid: '1',
    targetFid: '2',
    operation: 'add',
    timestamp: 1
  });
});
