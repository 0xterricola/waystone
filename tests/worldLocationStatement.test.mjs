import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/world/locationStatement.ts';
      export * from './src/world/destination.ts';
      export * from './src/world/protocol.ts';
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
  signWorldLocation,
  verifyWorldLocation,
  verifyPresenceStatement,
  atlasDestination,
  personalDestination,
  WORLD_AUDIENCE,
  WORLD_CONTENT_TOPIC,
  WORLD_LOCATION_DOMAIN
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;

async function participant() {
  const key = await createSessionKey();

  const statement = {
    network: 'hypersnap',
    fid: '21024',
    publicKey: key.publicKey,
    credentialDigest: 'ab'.repeat(32),
    joinId: key.challenge,
    sequence: 0,
    issuedAt: now,
    expiresAt: now + 60000,
    state: {
      kind: 'occupancy',
      destination: atlasDestination()
    }
  };

  return {
    key,
    statement,

    sign(changes = {}) {
      return signWorldLocation(
        {...statement, ...changes},
        key.privateKey,
        now
      );
    }
  };
}

test('Signed world occupancy round-trips canonically',
  async () => {
    const p = await participant();

    const bytes = await p.sign();

    const verified =
      await verifyWorldLocation(bytes, now);

    assert.deepEqual(
      verified,
      p.statement
    );

    assert.equal(
      Object.isFrozen(verified),
      true
    );

    assert.equal(
      Object.isFrozen(verified.state),
      true
    );

    assert.equal(
      Object.isFrozen(
        verified.state.destination
      ),
      true
    );
  }
);

test('World statement uses independent authorization scope',
  async () => {
    const p = await participant();

    const bytes = await p.sign();

    const wire = JSON.parse(
      new TextDecoder().decode(bytes)
    );

    assert.equal(wire[0], WORLD_LOCATION_DOMAIN);
    assert.equal(wire[2], WORLD_AUDIENCE);
    assert.equal(wire[3], WORLD_CONTENT_TOPIC);

    await assert.rejects(() =>
      verifyPresenceStatement(bytes, now)
    );
  }
);

test('Signed location snapshots identify Personal Worlds',
  async () => {
    const p = await participant();

    const destination = personalDestination({
      network: 'farcaster',
      fid: '42'
    });

    const verified = await verifyWorldLocation(
      await p.sign({
        sequence: 1,

        state: {
          kind: 'occupancy',
          destination
        }
      }),
      now
    );

    assert.deepEqual(
      verified.state.destination,
      destination
    );

    assert.equal(verified.sequence, 1);
  }
);

test('Departure carries no destination',
  async () => {
    const p = await participant();

    const bytes = await p.sign({
      sequence: 1,

      state: {
        kind: 'leave',
        destination: null
      }
    });

    const verified =
      await verifyWorldLocation(bytes, now);

    assert.deepEqual(
      verified.state,
      {
        kind: 'leave',
        destination: null
      }
    );

    await assert.rejects(() =>
      p.sign({
        state: {
          kind: 'leave',
          destination: atlasDestination()
        }
      })
    );
  }
);

test('All world statement bindings are signed',
  async () => {
    const p = await participant();

    const bytes = await p.sign();

    const original = JSON.parse(
      new TextDecoder().decode(bytes)
    );

    for (const [index, replacement] of [
      [0, 'foreign-domain'],
      [1, 2],
      [2, 'https://example.com'],
      [3, '/foreign/1/world/json'],
      [4, 'farcaster'],
      [5, '42'],
      [7, 'cd'.repeat(32)],
      [8, 'ef'.repeat(32)],
      [9, 1],
      [10, now + 1],
      [11, now + 59999],
      [13, '["personal","hypersnap","42"]']
    ]) {
      const altered = [...original];

      altered[index] = replacement;

      await assert.rejects(() =>
        verifyWorldLocation(
          new TextEncoder().encode(
            JSON.stringify(altered)
          ),
          now
        )
      );
    }
  }
);

test('Foreign signing keys cannot impersonate a world session',
  async () => {
    const p = await participant();
    const foreign = await createSessionKey();

    const bytes = await signWorldLocation(
      p.statement,
      foreign.privateKey,
      now
    );

    await assert.rejects(() =>
      verifyWorldLocation(bytes, now)
    );
  }
);

test('Invalid sequences and timestamps fail before signing',
  async () => {
    const p = await participant();

    for (const changes of [
      {sequence: -1},
      {sequence: 1.5},
      {sequence: Number.MAX_SAFE_INTEGER + 1},
      {issuedAt: now + 5001},
      {expiresAt: now},
      {expiresAt: now + 60001},
      {issuedAt: 0},
      {credentialDigest: 'invalid'},
      {joinId: 'invalid'}
    ]) {
      await assert.rejects(() =>
        p.sign(changes)
      );
    }
  }
);

test('Expired world statements cannot be verified',
  async () => {
    const p = await participant();

    const bytes = await p.sign();

    await assert.rejects(() =>
      verifyWorldLocation(
        bytes,
        now + 60000
      )
    );
  }
);

test('World statements reject noncanonical wire encoding',
  async () => {
    const p = await participant();

    const bytes = await p.sign();

    const text = new TextDecoder().decode(bytes);

    for (const altered of [
      ' ' + text,
      text + '\n',
      '\ufeff' + text,
      JSON.stringify({
        statement: JSON.parse(text)
      }),
      'x'.repeat(2049)
    ]) {
      await assert.rejects(() =>
        verifyWorldLocation(
          new TextEncoder().encode(altered),
          now
        )
      );
    }
  }
);

test('World signing snapshots mutable input before awaiting crypto',
  async () => {
    const p = await participant();

    const mutable = {
      ...p.statement,
      state: {
        kind: 'occupancy',
        destination: {
          kind: 'personal',
          network: 'hypersnap',
          fid: '42'
        }
      }
    };

    const pending = signWorldLocation(
      mutable,
      p.key.privateKey,
      now
    );

    mutable.sequence = 100;
    mutable.state.destination.fid = '99';

    const verified = await verifyWorldLocation(
      await pending,
      now
    );

    assert.equal(verified.sequence, 0);

    assert.equal(
      verified.state.destination.fid,
      '42'
    );
  }
);

test('Extractable private signing keys are rejected',
  async () => {
    const p = await participant();

    const keys = await crypto.subtle.generateKey(
      {name: 'ECDSA', namedCurve: 'P-256'},
      true,
      ['sign', 'verify']
    );

    await assert.rejects(() =>
      signWorldLocation(
        p.statement,
        keys.privateKey,
        now
      )
    );
  }
);
