import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/tavern/authorization.ts';
      export * from './src/tavern/credential.ts';
      export * from './src/tavern/presenceStatement.ts';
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
  createTavernAuthorization,
  encodeTavernCredential,
  verifyTavernCredential,
  verifyPresenceStatement
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;

async function fixture(network = 'hypersnap') {
  const key = await createSessionKey();
  const controller = new AbortController();

  let time = now;
  let current = true;

  const clock = () => time;

  const bytes = encodeTavernCredential({
    network,
    fid: '21024',
    publicKey: key.publicKey,
    joinId: key.challenge,
    issuedAt: now,
    expiresAt: now + 120_000,
    proof: network === 'hypersnap'
      ? '0x' + 'ab'.repeat(20)
      : 'Synthetic SIWF authorization',
    signature: '0x' + 'cd'.repeat(65)
  }, now);

  // Synthetic ownership boundary only.
  const credential = await verifyTavernCredential(
    bytes,
    async value => value,
    controller.signal,
    clock
  );

  const context = {
    signal: controller.signal,
    isCurrent: () => current,
    clock
  };

  const authorization = createTavernAuthorization(
    credential,
    key.privateKey,
    bytes,
    context
  );

  return {
    authorization,
    credential,
    controller,
    clock,

    setTime(value) {
      time = value;
    },

    setCurrent(value) {
      current = value;
    }
  };
}

test('Tavern authorization encapsulates keys for both networks',
  async () => {
    for (const network of ['hypersnap', 'farcaster']) {
      const { authorization: auth } =
        await fixture(network);

      assert.equal('privateKey' in auth, false);
      assert.equal(auth.isActive(), true);
      assert.ok(Object.isFrozen(auth));

      const bytes = auth.copyCredentialBytes();
      bytes.fill(0);

      assert.notEqual(
        auth.copyCredentialBytes()[0],
        0
      );

      const payload = await auth.signPresence('join');

      assert.equal(
        (await verifyPresenceStatement(payload, now))
          .network,
        network
      );

      auth.dispose();
    }
  }
);

test('Tavern authorization owns monotonic sequence numbers',
  async () => {
    const { authorization: auth } = await fixture();

    await assert.rejects(
      auth.signPresence('heartbeat')
    );

    await assert.rejects(
      auth.signPresence('leave')
    );

    const join = await verifyPresenceStatement(
      await auth.signPresence('join'),
      now
    );

    assert.equal(join.sequence, 0);

    await assert.rejects(auth.signPresence('join'));

    const heartbeat = await verifyPresenceStatement(
      await auth.signPresence('heartbeat'),
      now
    );

    assert.equal(heartbeat.sequence, 1);

    const leave = await verifyPresenceStatement(
      await auth.signPresence('leave'),
      now
    );

    assert.equal(leave.sequence, 2);

    assert.equal(auth.isActive(), false);

    await assert.rejects(
      auth.signPresence('heartbeat')
    );
  }
);

test('Tavern authorization rejects concurrent signing',
  async () => {
    const { authorization: auth } = await fixture();

    const first = auth.signPresence('join');

    await assert.rejects(auth.signPresence('join'));

    assert.equal(
      (await verifyPresenceStatement(await first, now))
        .sequence,
      0
    );

    auth.dispose();
  }
);

test('Tavern authorization invalidates pending signatures',
  async () => {
    const { authorization: auth } = await fixture();

    const pending = auth.signPresence('join');

    auth.dispose();

    await assert.rejects(pending);

    assert.equal(auth.isActive(), false);

    assert.throws(() => auth.copyCredentialBytes());

    await assert.rejects(auth.signPresence('join'));

    auth.dispose();
  }
);

test('Tavern authorization expires and bounds statement lifetime',
  async () => {
    const f = await fixture();
    const auth = f.authorization;

    const late = f.credential.expiresAt - 1000;

    f.setTime(late);

    const statement = await verifyPresenceStatement(
      await auth.signPresence('join'),
      late
    );

    assert.equal(
      statement.expiresAt,
      f.credential.expiresAt
    );

    f.setTime(f.credential.expiresAt);

    assert.equal(auth.isActive(), false);
    assert.throws(() => auth.copyCredentialBytes());

    await assert.rejects(
      auth.signPresence('heartbeat')
    );
  }
);

test('Tavern authorization disposes on external cancellation',
  async () => {
    const f = await fixture();

    const pending =
      f.authorization.signPresence('join');

    f.controller.abort();

    await assert.rejects(pending);

    assert.equal(f.authorization.isActive(), false);

    assert.throws(
      () => f.authorization.copyCredentialBytes()
    );
  }
);

test('Tavern authorization rejects changed identity context',
  async () => {
    const f = await fixture();

    f.setCurrent(false);

    await assert.rejects(
      f.authorization.signPresence('join')
    );

    f.setCurrent(true);

    assert.equal(f.authorization.isActive(), false);
  }
);

test('Tavern authorization rejects expiration during signing',
  async () => {
    const f = await fixture();

    const pending =
      f.authorization.signPresence('join');

    f.setTime(f.credential.expiresAt);

    await assert.rejects(pending);

    assert.equal(f.authorization.isActive(), false);
  }
);
