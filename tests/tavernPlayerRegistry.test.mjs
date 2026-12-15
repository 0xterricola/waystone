import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/tavern/playerRegistry.ts';
      export * from './src/tavern/presenceFrame.ts';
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
  createTavernPlayerRegistry,
  encodeTavernCredential,
  verifyTavernCredential,
  signPresenceStatement,
  encodeTavernPresenceFrame,
  verifyTavernPresenceFrame
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;

function harness(maxSessions = 512) {
  let time = now;

  const clock = () => time;
  const signal = new AbortController().signal;

  const registry = createTavernPlayerRegistry({
    clock,
    maxSessions
  });

  async function participant(
    network = 'hypersnap',
    fid = '21024'
  ) {
    const key = await createSessionKey();

    const bytes = encodeTavernCredential({
      network,
      fid,
      publicKey: key.publicKey,
      joinId: key.challenge,
      issuedAt: clock(),
      expiresAt: clock() + 120_000,
      proof: network === 'hypersnap'
        ? '0x' + 'ab'.repeat(20)
        : 'Synthetic SIWF authorization',
      signature: '0x' + 'cd'.repeat(65)
    }, clock());

    // Synthetic ownership boundary.
    // Presence signatures remain real P-256 signatures.
    const ownership = async value => value;

    const credential = await verifyTavernCredential(
      bytes,
      ownership,
      signal,
      clock
    );

    async function frame(kind, sequence) {
      const issuedAt = clock();

      const statement = await signPresenceStatement({
        network,
        fid,
        publicKey: credential.publicKey,
        joinId: credential.joinId,
        credentialDigest: credential.credentialDigest,
        sequence,
        issuedAt,
        expiresAt: Math.min(
          issuedAt + 60_000,
          credential.expiresAt
        ),
        kind
      }, key.privateKey, issuedAt);

      return verifyTavernPresenceFrame(
        encodeTavernPresenceFrame(bytes, statement),
        ownership,
        signal,
        clock
      );
    }

    return { credential, frame };
  }

  return {
    registry,
    participant,

    setTime(value) {
      time = value;
    }
  };
}

test('Registry separates identical FIDs on different networks',
  async () => {
    const h = harness();
    const a = await h.participant('hypersnap');
    const b = await h.participant('farcaster');

    assert.equal(
      h.registry.apply(await a.frame('join', 0)),
      'accepted'
    );

    assert.equal(
      h.registry.apply(await b.frame('join', 0)),
      'accepted'
    );

    assert.deepEqual(
      h.registry.getPlayers().map(p => p.identity),
      ['farcaster:21024', 'hypersnap:21024']
    );
  }
);

test('Registry discovers players from independent heartbeats',
  async () => {
    const h = harness();
    const a = await h.participant();

    assert.equal(
      h.registry.apply(await a.frame('heartbeat', 5)),
      'accepted'
    );

    assert.equal(h.registry.getPlayers().length, 1);
  }
);

test('Registry rejects duplicates and out-of-order messages',
  async () => {
    const h = harness();
    const a = await h.participant();

    const join = await a.frame('join', 0);
    const first = await a.frame('heartbeat', 1);
    const second = await a.frame('heartbeat', 2);

    assert.equal(h.registry.apply(join), 'accepted');
    assert.equal(h.registry.apply(second), 'accepted');

    assert.equal(h.registry.apply(first), 'replay');
    assert.equal(h.registry.apply(second), 'replay');
    assert.equal(h.registry.apply(join), 'replay');

    assert.equal(h.registry.getPlayers().length, 1);
  }
);

test('Registry replay protection ignores signature-byte variation',
  async () => {
    const h = harness();
    const a = await h.participant();

    // Independently signed statements at the same sequence.
    const first = await a.frame('join', 0);
    const second = await a.frame('join', 0);

    assert.equal(h.registry.apply(first), 'accepted');
    assert.equal(h.registry.apply(second), 'replay');
  }
);

test('Registry aggregates multiple devices for one identity',
  async () => {
    const h = harness();
    const a = await h.participant();
    const b = await h.participant();

    h.registry.apply(await a.frame('join', 0));
    h.registry.apply(await b.frame('join', 0));

    const players = h.registry.getPlayers();

    assert.equal(players.length, 1);
    assert.equal(players[0].activeSessions, 2);

    h.registry.apply(await a.frame('leave', 1));

    assert.equal(
      h.registry.getPlayers()[0].activeSessions,
      1
    );

    h.registry.apply(await b.frame('leave', 1));

    assert.equal(h.registry.getPlayers().length, 0);
  }
);

test('Registry departure permanently invalidates a join session',
  async () => {
    const h = harness();
    const a = await h.participant();

    const join = await a.frame('join', 0);
    const heartbeat = await a.frame('heartbeat', 1);
    const leave = await a.frame('leave', 2);
    const later = await a.frame('heartbeat', 3);

    h.registry.apply(join);

    assert.equal(h.registry.apply(leave), 'accepted');
    assert.equal(h.registry.apply(heartbeat), 'departed');
    assert.equal(h.registry.apply(later), 'departed');
    assert.equal(h.registry.apply(join), 'departed');

    assert.equal(h.registry.getPlayers().length, 0);
    assert.equal(h.registry.getTrackedSessionCount(), 1);
  }
);

test('Registry records departure before delayed join delivery',
  async () => {
    const h = harness();
    const a = await h.participant();

    const join = await a.frame('join', 0);
    const leave = await a.frame('leave', 1);

    assert.equal(h.registry.apply(leave), 'accepted');
    assert.equal(h.registry.apply(join), 'departed');
    assert.equal(h.registry.getPlayers().length, 0);
  }
);

test('Registry permits a fresh authorized visit after departure',
  async () => {
    const h = harness();
    const a = await h.participant();

    h.registry.apply(await a.frame('join', 0));
    h.registry.apply(await a.frame('leave', 1));

    const replacement = await h.participant();

    assert.equal(
      h.registry.apply(await replacement.frame('join', 0)),
      'accepted'
    );

    assert.equal(h.registry.getPlayers().length, 1);
    assert.equal(h.registry.getTrackedSessionCount(), 2);
  }
);

test('Registry hides inactive players but retains sequence state',
  async () => {
    const h = harness();
    const a = await h.participant();

    h.registry.apply(await a.frame('join', 0));

    h.setTime(now + 60_000);

    assert.equal(h.registry.getPlayers().length, 0);
    assert.equal(h.registry.getTrackedSessionCount(), 1);

    const heartbeat = await a.frame('heartbeat', 2);

    assert.equal(
      h.registry.apply(heartbeat),
      'accepted'
    );

    assert.equal(h.registry.getPlayers().length, 1);

    const older = await a.frame('heartbeat', 1);

    assert.equal(h.registry.apply(older), 'replay');
  }
);

test('Registry retains tombstones until credential expiration',
  async () => {
    const h = harness();
    const a = await h.participant();

    h.registry.apply(await a.frame('leave', 1));

    h.setTime(now + 60_001);

    assert.equal(h.registry.getTrackedSessionCount(), 1);

    h.setTime(now + 120_000);

    assert.equal(h.registry.getTrackedSessionCount(), 0);
  }
);

test('Registry rejects expired frames after clock rollback',
  async () => {
    const h = harness();
    const a = await h.participant();
    const join = await a.frame('join', 0);

    h.registry.apply(join);

    h.setTime(now + 120_000);

    assert.equal(h.registry.getTrackedSessionCount(), 0);

    h.setTime(now);

    assert.equal(h.registry.apply(join), 'expired');
    assert.equal(h.registry.getPlayers().length, 0);
  }
);

test('Registry rejects stale frames after asynchronous verification',
  async () => {
    const h = harness();
    const a = await h.participant();
    const frame = await a.frame('join', 0);

    h.setTime(now + 60_000);

    assert.equal(h.registry.apply(frame), 'expired');
    assert.equal(h.registry.getPlayers().length, 0);
  }
);

test('Registry capacity never evicts unexpired replay state',
  async () => {
    const h = harness(2);

    const a = await h.participant();
    const b = await h.participant('hypersnap', '4167');
    const c = await h.participant('hypersnap', '123');

    h.registry.apply(await a.frame('join', 0));
    h.registry.apply(await a.frame('leave', 1));
    h.registry.apply(await b.frame('join', 0));

    assert.equal(
      h.registry.apply(await c.frame('join', 0)),
      'capacity'
    );

    assert.equal(
      h.registry.apply(await a.frame('heartbeat', 2)),
      'departed'
    );

    assert.equal(h.registry.getTrackedSessionCount(), 2);

    h.setTime(now + 120_000);

    const fresh = await h.participant();

    assert.equal(
      h.registry.apply(await fresh.frame('join', 0)),
      'accepted'
    );

    assert.equal(h.registry.getTrackedSessionCount(), 1);
  }
);

test('Registry exposes immutable minimal player snapshots',
  async () => {
    const h = harness();
    const a = await h.participant();

    h.registry.apply(await a.frame('join', 0));

    const players = h.registry.getPlayers();

    assert.ok(Object.isFrozen(players));
    assert.ok(Object.isFrozen(players[0]));

    for (const field of [
      'proof',
      'signature',
      'publicKey',
      'credentialDigest',
      'joinId'
    ]) {
      assert.equal(field in players[0], false);
    }
  }
);

test('Registry close permanently clears all participant state',
  async () => {
    const h = harness();
    const a = await h.participant();

    const join = await a.frame('join', 0);

    h.registry.apply(join);

    h.registry.close();
    h.registry.close();

    assert.equal(h.registry.getPlayers().length, 0);
    assert.equal(h.registry.getTrackedSessionCount(), 0);
    assert.equal(h.registry.apply(join), 'closed');
  }
);
