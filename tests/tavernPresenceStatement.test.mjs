import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/tavern/presenceStatement.ts';
      export * from './src/tavern/protocol.ts';
      export * from './src/auth/identity.ts';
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
  createSessionKey,
  createPresenceJoinId,
  signPresenceStatement,
  verifyPresenceStatement,
  PRESENCE_TTL
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;
const encode = value =>
  new TextEncoder().encode(JSON.stringify(value));

async function fixture(network = 'hypersnap') {
  const key = await createSessionKey();

  return {
    key,
    statement: {
      network,
      fid: '21024',
      publicKey: key.publicKey,
      credentialDigest: 'ab'.repeat(32),
      joinId: createPresenceJoinId(),
      sequence: 0,
      issuedAt: now,
      expiresAt: now + PRESENCE_TTL,
      kind: 'join'
    }
  };
}

test('presence statements use real non-exportable P-256 keys',
  async () => {
    for (const network of ['hypersnap', 'farcaster']) {
      const { key, statement } = await fixture(network);

      assert.equal(key.privateKey.extractable, false);

      const payload = await signPresenceStatement(
        statement, key.privateKey, now
      );

      const verified = await verifyPresenceStatement(
        payload, now
      );

      assert.deepEqual(verified, statement);
      assert.ok(Object.isFrozen(verified));
    }
  }
);

test('presence signatures bind every protocol field', async () => {
  const { key, statement } = await fixture();

  const payload = await signPresenceStatement(
    statement, key.privateKey, now
  );

  const frame = JSON.parse(
    new TextDecoder().decode(payload)
  );

  const substitutions = [
    [0, 'foreign:presence'],
    [1, 2],
    [2, 'https://foreign.example/'],
    [3, '/foreign/1/tavern/json'],
    [4, 'farcaster'],
    [5, '4167'],
    [6, (await createSessionKey()).publicKey],
    [7, 'cd'.repeat(32)],
    [8, createPresenceJoinId()],
    [10, now - 1000],
    [11, now + 1000],
    [13, '00'.repeat(64)]
  ];

  for (const [index, value] of substitutions) {
    const changed = [...frame];
    changed[index] = value;

    await assert.rejects(
      verifyPresenceStatement(encode(changed), now)
    );
  }

  const changed = [...frame];
  changed[9] = 1;
  changed[12] = 'heartbeat';

  await assert.rejects(
    verifyPresenceStatement(encode(changed), now)
  );
});

test('presence signatures cannot substitute another public key',
  async () => {
    const { key, statement } = await fixture();
    const foreign = await createSessionKey();

    const payload = await signPresenceStatement(
      { ...statement, publicKey: foreign.publicKey },
      key.privateKey,
      now
    );

    await assert.rejects(
      verifyPresenceStatement(payload, now)
    );
  }
);

test('presence statements enforce bounded lifetime',
  async () => {
    const { key, statement } = await fixture();

    const payload = await signPresenceStatement(
      statement, key.privateKey, now
    );

    await assert.rejects(
      verifyPresenceStatement(
        payload, statement.expiresAt
      )
    );

    await assert.rejects(
      verifyPresenceStatement(payload, now - 5001)
    );

    await assert.rejects(
      signPresenceStatement({
        ...statement,
        expiresAt: now + PRESENCE_TTL + 1
      }, key.privateKey, now)
    );
  }
);

test('presence statements enforce canonical account identifiers',
  async () => {
    const { key, statement } = await fixture();

    for (const fid of [
      21024, '0', '021024', '-1',
      '18446744073709551616'
    ]) {
      await assert.rejects(
        signPresenceStatement(
          { ...statement, fid },
          key.privateKey,
          now
        )
      );
    }
  }
);

test('presence statements reject malformed sequence and message kinds',
  async () => {
    const { key, statement } = await fixture();

    for (const changed of [
      { sequence: -1 },
      { sequence: 1 },
      { sequence: 0.5 },
      { kind: 'heartbeat' },
      { kind: 'leave' },
      { kind: 'chat' }
    ]) {
      await assert.rejects(
        signPresenceStatement(
          { ...statement, ...changed },
          key.privateKey,
          now
        )
      );
    }

    for (const kind of ['heartbeat', 'leave']) {
      const payload = await signPresenceStatement(
        { ...statement, kind, sequence: 1 },
        key.privateKey,
        now
      );

      assert.equal(
        (await verifyPresenceStatement(payload, now)).kind,
        kind
      );
    }
  }
);

test('presence statements reject noncanonical and oversized frames',
  async () => {
    const { key, statement } = await fixture();

    const payload = await signPresenceStatement(
      statement, key.privateKey, now
    );

    const text = new TextDecoder().decode(payload);

    for (const invalid of [
      new Uint8Array(0),
      new Uint8Array(2049),
      Uint8Array.of(255, 254),
      new TextEncoder().encode(' ' + text),
      new TextEncoder().encode('\uFEFF' + text),
      encode([...JSON.parse(text), 'extra']),
      encode({ statement: JSON.parse(text) })
    ]) {
      await assert.rejects(
        verifyPresenceStatement(invalid, now)
      );
    }
  }
);

test('presence signing snapshots fields before asynchronous work',
  async () => {
    const { key, statement } = await fixture();

    const signing = signPresenceStatement(
      statement, key.privateKey, now
    );

    statement.fid = '4167';

    const verified = await verifyPresenceStatement(
      await signing, now
    );

    assert.equal(verified.fid, '21024');
  }
);

test('presence signature verification is not credential verification',
  async () => {
    const { key, statement } = await fixture();

    // A valid key signature can claim an arbitrary FID.
    // Account ownership must be checked separately.
    const claimed = {
      ...statement,
      fid: '99999'
    };

    const payload = await signPresenceStatement(
      claimed, key.privateKey, now
    );

    const verified = await verifyPresenceStatement(
      payload, now
    );

    assert.equal(verified.fid, '99999');
  }
);
