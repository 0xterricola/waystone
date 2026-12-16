import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/tavern/privateSelection.ts';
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
  privateSessionId,
  selectPrivatePeer,
  privateThread
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

function binding(
  fid,
  suffix,
  network = 'hypersnap'
) {
  return Object.freeze({
    network,
    fid,
    joinId: suffix.repeat(64),
    credentialDigest: suffix.repeat(64),
    encryptionPublicKey:
      '04' + suffix.repeat(128)
  });
}

function message(sender, recipient, id) {
  return Object.freeze({
    id,
    sender,
    recipient,
    issuedAt: 1800000000000,
    sequence: 0,
    text: id
  });
}

test('Private selection never defaults to the first peer', () => {
  const a = binding('21024', 'a');

  assert.equal(
    selectPrivatePeer([a], ''),
    null
  );

  assert.equal(
    selectPrivatePeer(
      [a], privateSessionId(a)
    ),
    a
  );
});

test('Private selection does not follow replacement sessions', () => {
  const original = binding('21024', 'a');
  const replacement = binding('21024', 'b');

  assert.equal(
    selectPrivatePeer(
      [replacement],
      privateSessionId(original)
    ),
    null
  );
});

test('Private selection distinguishes network-scoped identities', () => {
  const a = binding('21024', 'a');

  const b = binding(
    '21024', 'a', 'farcaster'
  );

  assert.notEqual(
    privateSessionId(a),
    privateSessionId(b)
  );

  assert.equal(
    selectPrivatePeer(
      [b], privateSessionId(a)
    ),
    null
  );
});

test('Private selection binds credentials and encryption keys', () => {
  const a = binding('21024', 'a');

  for (const changed of [
    {
      ...a,
      credentialDigest: 'b'.repeat(64)
    },
    {
      ...a,
      encryptionPublicKey:
        '04' + 'b'.repeat(128)
    }
  ]) {
    assert.equal(
      selectPrivatePeer(
        [changed],
        privateSessionId(a)
      ),
      null
    );
  }
});

test('Private thread contains only exact bidirectional session messages', () => {
  const own = binding('21024', 'a');
  const peer = binding('21025', 'b');
  const other = binding('21026', 'c');

  const replacement = binding(
    '21025', 'd'
  );

  const messages = [
    message(own, peer, 'outgoing'),
    message(peer, own, 'incoming'),
    message(other, own, 'other sender'),
    message(own, other, 'other recipient'),
    message(replacement, own, 'replacement'),
    message(peer, other, 'foreign thread')
  ];

  assert.deepEqual(
    privateThread(
      messages, own, peer
    ).map(m => m.id),
    ['outgoing', 'incoming']
  );
});

test('Private thread cannot expose history without explicit selection', () => {
  const own = binding('21024', 'a');
  const peer = binding('21025', 'b');

  const messages = [
    message(own, peer, 'private')
  ];

  assert.deepEqual(
    privateThread(messages, own, null),
    []
  );

  assert.deepEqual(
    privateThread(messages, null, peer),
    []
  );
});

test('Recipient refresh does not change the selection identity', () => {
  const original = binding('21024', 'a');

  const refreshed = Object.freeze({
    ...original,
    issuedAt: 1800000020000,
    validUntil: 1800000080000
  });

  assert.equal(
    privateSessionId(original),
    privateSessionId(refreshed)
  );

  assert.equal(
    selectPrivatePeer(
      [refreshed],
      privateSessionId(original)
    ),
    refreshed
  );
});
