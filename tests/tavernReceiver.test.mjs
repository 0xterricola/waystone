import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/tavern/receiver.ts';
      export * from './src/tavern/credential.ts';
      export * from './src/tavern/presenceStatement.ts';
      export * from './src/tavern/presenceFrame.ts';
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
  createTavernReceiver,
  encodeTavernCredential,
  verifyTavernCredential,
  signPresenceStatement,
  encodeTavernPresenceFrame,
  MAX_LOOKUPS_PER_WINDOW,
  LOOKUP_WINDOW,
  OWNERSHIP_FRESHNESS
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;

function harness(options = {}) {
  let time = now;
  const calls = [];
  const clock = () => time;

  const receiver = createTavernReceiver({
    clock,
    hypersnap: async c => {
      calls.push('hypersnap');
      return c;
    },
    farcaster: async c => {
      calls.push('farcaster');
      return c;
    },
    ...options
  });

  async function participant(network = 'hypersnap') {
    const key = await createSessionKey();

    const bytes = encodeTavernCredential({
      network,
      fid: '21024',
      publicKey: key.publicKey,
      joinId: key.challenge,
      issuedAt: now,
      expiresAt: now + 180_000,
      proof: network === 'hypersnap'
        ? '0x' + 'ab'.repeat(20)
        : 'Synthetic SIWF proof',
      signature: '0x' + 'cd'.repeat(65)
    }, now);

    const c = await verifyTavernCredential(
      bytes,
      async value => value,
      new AbortController().signal,
      clock
    );

    return async (kind = 'join', sequence = 0) => {
      const statement = await signPresenceStatement({
        network,
        fid: c.fid,
        publicKey: c.publicKey,
        joinId: c.joinId,
        credentialDigest: c.credentialDigest,
        sequence,
        issuedAt: clock(),
        expiresAt: Math.min(
          clock() + 60_000, c.expiresAt
        ),
        kind
      }, key.privateKey, clock());

      return encodeTavernPresenceFrame(bytes, statement);
    };
  }

  return {
    receiver,
    participant,
    calls,
    setTime(value) { time = value; }
  };
}

test('Receiver dispatches independent network verifiers', async () => {
  const h = harness();

  const a = await h.participant();
  const b = await h.participant('farcaster');

  assert.equal(await h.receiver.receive(await a()), 'accepted');
  assert.equal(await h.receiver.receive(await b()), 'accepted');

  assert.deepEqual(h.calls, ['hypersnap', 'farcaster']);
  assert.equal(h.receiver.getPlayers().length, 2);

  h.receiver.close();
});

test('Receiver caches verified ownership and rejects replay', async () => {
  const h = harness();
  const frame = await h.participant();
  const join = await frame();

  assert.equal(await h.receiver.receive(join), 'accepted');
  assert.equal(await h.receiver.receive(join), 'replay');

  h.setTime(now + 20_000);

  assert.equal(
    await h.receiver.receive(await frame('heartbeat', 1)),
    'accepted'
  );

  assert.equal(h.calls.length, 1);

  h.setTime(now + OWNERSHIP_FRESHNESS);

  assert.equal(
    await h.receiver.receive(await frame('heartbeat', 2)),
    'accepted'
  );

  assert.equal(h.calls.length, 2);

  h.receiver.close();
});

test('Receiver never caches failed ownership verification', async () => {
  let calls = 0;

  const h = harness({
    hypersnap: async c => {
      if (++calls === 1) throw new Error('Unavailable');
      return c;
    }
  });

  const frame = await h.participant();
  const payload = await frame();

  assert.equal(await h.receiver.receive(payload), 'invalid');
  assert.equal(await h.receiver.receive(payload), 'accepted');
  assert.equal(calls, 2);

  h.receiver.close();
});

test('Receiver never caches mismatched ownership bindings', async () => {
  let calls = 0;

  const h = harness({
    hypersnap: async c => {
      return ++calls === 1 ? { ...c, fid: '1' } : c;
    }
  });

  const frame = await h.participant();
  const payload = await frame();

  assert.equal(await h.receiver.receive(payload), 'invalid');
  assert.equal(await h.receiver.receive(payload), 'accepted');
  assert.equal(calls, 2);

  h.receiver.close();
});

test('Receiver drops excess work without queueing', async () => {
  let entered;
  let release;

  const started = new Promise(r => { entered = r; });
  const gate = new Promise(r => { release = r; });

  const h = harness({
    maxInFlight: 1,
    hypersnap: async c => {
      entered();
      await gate;
      return c;
    }
  });

  const frame = await h.participant();
  const payload = await frame();

  const first = h.receiver.receive(payload);
  await started;

  assert.equal(await h.receiver.receive(payload), 'busy');

  release();

  assert.equal(await first, 'accepted');

  h.receiver.close();
});

test('Receiver closes without accepting late verification', async () => {
  let entered;
  let release;

  const started = new Promise(r => { entered = r; });
  const gate = new Promise(r => { release = r; });

  const h = harness({
    hypersnap: async c => {
      entered();
      await gate;
      return c;
    }
  });

  const frame = await h.participant();
  const payload = await frame();

  const pending = h.receiver.receive(payload);
  await started;

  h.receiver.close();
  release();

  assert.equal(await pending, 'closed');
  assert.equal(await h.receiver.receive(payload), 'closed');
  assert.deepEqual(h.receiver.getPlayers(), []);
});

test('Receiver bounds sustained ownership lookup attempts', async () => {
  let calls = 0;

  const h = harness({
    hypersnap: async () => {
      calls++;
      throw new Error('Unavailable');
    }
  });

  const frame = await h.participant();
  const payload = await frame();

  for (let i = 0; i < MAX_LOOKUPS_PER_WINDOW; i++) {
    assert.equal(
      await h.receiver.receive(payload),
      'invalid'
    );
  }

  assert.equal(
    await h.receiver.receive(payload),
    'rate-limited'
  );

  assert.equal(calls, MAX_LOOKUPS_PER_WINDOW);

  h.setTime(now + LOOKUP_WINDOW);

  assert.equal(await h.receiver.receive(payload), 'invalid');
  assert.equal(calls, MAX_LOOKUPS_PER_WINDOW + 1);

  h.receiver.close();
});

test('Receiver rejects malformed traffic before ownership lookup', async () => {
  const h = harness();

  assert.equal(
    await h.receiver.receive(Uint8Array.of(255)),
    'invalid'
  );

  assert.equal(h.calls.length, 0);
  assert.deepEqual(h.receiver.getPlayers(), []);

  h.receiver.close();
});

test('Receiver preserves departure tombstones through cached verification', async () => {
  const h = harness();
  const frame = await h.participant();

  assert.equal(await h.receiver.receive(await frame()), 'accepted');

  assert.equal(
    await h.receiver.receive(await frame('leave', 1)),
    'accepted'
  );

  assert.equal(
    await h.receiver.receive(await frame('heartbeat', 2)),
    'departed'
  );

  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.receiver.getPlayers(), []);

  h.receiver.close();
});
