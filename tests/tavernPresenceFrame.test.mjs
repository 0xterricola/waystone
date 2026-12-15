import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/tavern/presenceFrame.ts';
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
  signPresenceStatement,
  encodeTavernPresenceFrame,
  decodeTavernPresenceFrame,
  verifyTavernPresenceFrame
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;
const encode = value =>
  new TextEncoder().encode(JSON.stringify(value));

const parse = bytes =>
  JSON.parse(new TextDecoder().decode(bytes));

async function fixture(network = 'hypersnap') {
  const key = await createSessionKey();
  const controller = new AbortController();

  let time = now;
  let lookups = 0;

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

  const auth = createTavernAuthorization(
    credential,
    key.privateKey,
    bytes,
    {
      signal: controller.signal,
      isCurrent: () => true,
      clock
    }
  );

  const ownership = async (value, signal) => {
    signal.throwIfAborted();
    lookups++;
    return value;
  };

  const statement = await auth.signPresence('join');

  return {
    auth,
    key,
    bytes,
    credential,
    statement,
    controller,
    clock,
    ownership,
    lookups: () => lookups,

    setTime(value) {
      time = value;
    },

    verify(
      payload,
      verifier = ownership
    ) {
      return verifyTavernPresenceFrame(
        payload,
        verifier,
        controller.signal,
        clock
      );
    },

    frame() {
      return encodeTavernPresenceFrame(
        bytes,
        statement
      );
    }
  };
}

test('Tavern wire frames authenticate both networks',
  async () => {
    for (const network of ['hypersnap', 'farcaster']) {
      const f = await fixture(network);

      const frame = f.frame();

      assert.ok(frame.byteLength <= 16384);

      const decoded = decodeTavernPresenceFrame(frame);

      assert.deepEqual(decoded.credentialBytes, f.bytes);
      assert.deepEqual(decoded.statementBytes, f.statement);

      const verified = await f.verify(frame);

      assert.equal(verified.statement.network, network);
      assert.equal(verified.statement.fid, '21024');
      assert.equal(verified.statement.kind, 'join');
      assert.equal(f.lookups(), 1);

      f.auth.dispose();
    }
  }
);

test('Tavern heartbeat is independently discoverable',
  async () => {
    const f = await fixture();

    f.setTime(now + 20_000);

    const heartbeat =
      await f.auth.signPresence('heartbeat');

    const frame = encodeTavernPresenceFrame(
      f.auth.copyCredentialBytes(),
      heartbeat
    );

    const verified = await f.verify(frame);

    assert.equal(verified.statement.kind, 'heartbeat');
    assert.equal(verified.statement.sequence, 1);

    f.auth.dispose();
  }
);

test('Tavern departure carries its credential after disposal',
  async () => {
    const f = await fixture();

    const bytes = f.auth.copyCredentialBytes();

    const leave = await f.auth.signPresence('leave');

    assert.equal(f.auth.isActive(), false);

    const verified = await f.verify(
      encodeTavernPresenceFrame(bytes, leave)
    );

    assert.equal(verified.statement.kind, 'leave');
    assert.equal(verified.statement.sequence, 1);
  }
);

test('Tavern wire frames reject invalid envelopes',
  async () => {
    const f = await fixture();
    const frame = parse(f.frame());

    for (const invalid of [
      [],
      ['foreign:frame', ...frame.slice(1)],
      [frame[0], 2, ...frame.slice(2)],
      [...frame, 'extra'],
      [frame[0], 1, {}, frame[3]],
      [frame[0], 1, frame[2], 'invalid']
    ]) {
      await assert.rejects(
        f.verify(encode(invalid))
      );
    }

    for (const invalid of [
      new Uint8Array(0),
      new Uint8Array(16385),
      Uint8Array.of(255, 254),
      new TextEncoder().encode(
        ' ' + JSON.stringify(frame)
      )
    ]) {
      await assert.rejects(f.verify(invalid));
    }

    assert.equal(f.lookups(), 0);
    f.auth.dispose();
  }
);

test('Tavern wire frames enforce component limits',
  async () => {
    const f = await fixture();
    const frame = parse(f.frame());

    await assert.rejects(f.verify(encode([
      frame[0],
      frame[1],
      ['x'.repeat(12288)],
      frame[3]
    ])));

    await assert.rejects(f.verify(encode([
      frame[0],
      frame[1],
      frame[2],
      ['x'.repeat(2048)]
    ])));

    assert.throws(() =>
      encodeTavernPresenceFrame(
        f.bytes,
        new Uint8Array(2049)
      )
    );

    assert.equal(f.lookups(), 0);
    f.auth.dispose();
  }
);

test('Invalid presence signatures trigger no ownership lookup',
  async () => {
    const f = await fixture();

    const statement = parse(f.statement);
    statement[13] = '00'.repeat(64);

    await assert.rejects(f.verify(
      encodeTavernPresenceFrame(
        f.bytes,
        encode(statement)
      )
    ));

    assert.equal(f.lookups(), 0);
    f.auth.dispose();
  }
);

test('Substituted credentials trigger no ownership lookup',
  async () => {
    const first = await fixture();
    const second = await fixture();

    await assert.rejects(first.verify(
      encodeTavernPresenceFrame(
        second.bytes,
        first.statement
      )
    ), /binding mismatch/);

    assert.equal(first.lookups(), 0);

    first.auth.dispose();
    second.auth.dispose();
  }
);

test('Signed foreign identity claims fail before ownership lookup',
  async () => {
    const f = await fixture();
    const c = f.credential;

    const statement = await signPresenceStatement({
      network: c.network,
      fid: '4167',
      publicKey: c.publicKey,
      credentialDigest: c.credentialDigest,
      joinId: c.joinId,
      sequence: 0,
      issuedAt: now,
      expiresAt: now + 60_000,
      kind: 'join'
    }, f.key.privateKey, now);

    await assert.rejects(f.verify(
      encodeTavernPresenceFrame(
        f.bytes,
        statement
      )
    ), /binding mismatch/);

    assert.equal(f.lookups(), 0);
    f.auth.dispose();
  }
);

test('Valid presence signatures still require verified ownership',
  async () => {
    const f = await fixture();

    await assert.rejects(
      f.verify(f.frame(), async () => {
        throw new Error('Synthetic ownership rejected');
      }),
      /ownership rejected/
    );

    f.auth.dispose();
  }
);

test('Tavern wire verification rejects expiration during lookup',
  async () => {
    const f = await fixture();

    await assert.rejects(
      f.verify(f.frame(), async value => {
        f.setTime(now + 60_000);
        return value;
      })
    );

    f.auth.dispose();
  }
);

test('Tavern wire verification rejects cancellation during lookup',
  async () => {
    const f = await fixture();

    await assert.rejects(
      f.verify(f.frame(), async value => {
        f.controller.abort();
        return value;
      })
    );

    assert.equal(f.auth.isActive(), false);
  }
);

test('Tavern wire verification snapshots incoming bytes',
  async () => {
    const f = await fixture();

    const frame = f.frame();

    const pending = f.verify(frame);

    frame.fill(0);

    assert.equal(
      (await pending).statement.fid,
      '21024'
    );

    f.auth.dispose();
  }
);

test('Tavern frame authentication is not replay protection',
  async () => {
    const f = await fixture();
    const frame = f.frame();

    const first = await f.verify(frame);
    const second = await f.verify(frame);

    assert.deepEqual(first.statement, second.statement);

    // Stateful duplicate rejection belongs to the
    // receiver's player registry.
    f.auth.dispose();
  }
);
