import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/world/occupancyRegistry.ts';
      export * from './src/world/credential.ts';
      export * from './src/world/locationFrame.ts';
      export * from './src/world/locationStatement.ts';
      export * from './src/world/destination.ts';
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
  createWorldOccupancyRegistry,
  createWorldDestinationPolicy,
  encodeWorldCredential,
  verifyWorldCredential,
  signWorldLocation,
  encodeWorldLocationFrame,
  verifyWorldLocationFrame,
  atlasDestination,
  personalDestination
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;
const ownership = async c => c;

const atlas = atlasDestination();

const personal = personalDestination({
  network: 'farcaster',
  fid: '42'
});

async function participant(options = {}) {
  const key = options.key ??
    await createSessionKey();

  const credential = {
    network: 'hypersnap',
    fid: '21024',
    publicKey: key.publicKey,
    joinId: key.challenge,
    issuedAt: now,
    expiresAt: now + 180000,
    proof: '0x' + 'ab'.repeat(20),
    signature: '0x' + 'cd'.repeat(65),
    ...options.credential
  };

  const signal =
    new AbortController().signal;

  const bytes =
    encodeWorldCredential(credential, now);

  const verified =
    await verifyWorldCredential(
      bytes,
      ownership,
      signal,
      () => now
    );

  async function frame({
    sequence = 0,
    time = now,
    destination = atlas,
    leave = false
  } = {}) {
    const statement = {
      network: credential.network,
      fid: credential.fid,
      publicKey: credential.publicKey,
      joinId: credential.joinId,
      credentialDigest:
        verified.credentialDigest,
      sequence,
      issuedAt: time,
      expiresAt: Math.min(
        time + 60000,
        credential.expiresAt
      ),
      state: leave
        ? {kind: 'leave', destination: null}
        : {kind: 'occupancy', destination}
    };

    const signed = await signWorldLocation(
      statement,
      key.privateKey,
      time
    );

    return verifyWorldLocationFrame(
      encodeWorldLocationFrame(
        bytes,
        signed,
        time
      ),
      ownership,
      signal,
      () => time
    );
  }

  return {key, credential, frame};
}

async function fixture(maxSessions = 512) {
  let time = now;

  const policy =
    await createWorldDestinationPolicy();

  const registry =
    createWorldOccupancyRegistry({
      policy,
      maxSessions,
      clock: () => time
    });

  return {
    registry,
    advance(ms) {
      time += ms;
    },
    setTime(value) {
      time = value;
    },
    apply(frame, freshness = 60000) {
      return registry.apply(
        frame,
        time + freshness
      );
    }
  };
}

test('Authenticated traveler occupies Atlas',
  async () => {
    const f = await fixture();
    const p = await participant();

    assert.equal(
      f.apply(await p.frame()),
      'accepted'
    );

    const travelers =
      f.registry.getTravelers(atlas);

    assert.equal(travelers.length, 1);
    assert.equal(travelers[0].fid, '21024');
    assert.equal(Object.isFrozen(travelers), true);
    assert.equal(Object.isFrozen(travelers[0]), true);
    assert.equal(
      Object.isFrozen(travelers[0].destination),
      true
    );
  }
);

test('Destination transitions replace prior occupancy',
  async () => {
    const f = await fixture();
    const p = await participant();

    f.apply(await p.frame());

    f.advance(1000);

    assert.equal(
      f.apply(await p.frame({
        sequence: 1,
        time: now + 1000,
        destination: personal
      })),
      'accepted'
    );

    assert.equal(
      f.registry.getTravelers(atlas).length,
      0
    );

    assert.equal(
      f.registry.getTravelers(personal).length,
      1
    );

    assert.equal(
      f.registry.getTrackedSessionCount(),
      1
    );
  }
);

test('Late arrivals can accept noninitial snapshots',
  async () => {
    const f = await fixture();
    const p = await participant();

    assert.equal(
      f.apply(await p.frame({
        sequence: 25,
        destination: personal
      })),
      'accepted'
    );

    assert.equal(
      f.registry.getTravelers()[0].sequence,
      25
    );
  }
);

test('Duplicate and reordered sequences cannot restore prior state',
  async () => {
    const f = await fixture();
    const p = await participant();

    const old = await p.frame();

    const latest = await p.frame({
      sequence: 2,
      destination: personal
    });

    assert.equal(f.apply(latest), 'accepted');
    assert.equal(f.apply(latest), 'replay');
    assert.equal(f.apply(old), 'replay');

    assert.deepEqual(
      f.registry.getTravelers()[0].destination,
      personal
    );
  }
);

test('Newer sequence with older issuance is rejected',
  async () => {
    const f = await fixture();
    const p = await participant();

    f.advance(1000);

    assert.equal(
      f.apply(await p.frame({
        sequence: 1,
        time: now + 1000
      })),
      'accepted'
    );

    assert.equal(
      f.apply(await p.frame({
        sequence: 2,
        time: now
      })),
      'replay'
    );
  }
);

test('Signed departure permanently closes that session',
  async () => {
    const f = await fixture();
    const p = await participant();

    f.apply(await p.frame());

    assert.equal(
      f.apply(await p.frame({
        sequence: 1,
        leave: true
      })),
      'accepted'
    );

    assert.equal(
      f.registry.getTravelers().length,
      0
    );

    assert.equal(
      f.apply(await p.frame({
        sequence: 2
      })),
      'departed'
    );

    assert.equal(
      f.registry.getTrackedSessionCount(),
      1
    );
  }
);

test('Departure received before occupancy creates tombstone',
  async () => {
    const f = await fixture();
    const p = await participant();

    assert.equal(
      f.apply(await p.frame({
        sequence: 10,
        leave: true
      })),
      'accepted'
    );

    assert.equal(
      f.apply(await p.frame({
        sequence: 11
      })),
      'departed'
    );
  }
);

test('Occupancy expiration retains replay protection',
  async () => {
    const f = await fixture();
    const p = await participant();

    f.apply(await p.frame({sequence: 4}));

    f.advance(60000);

    assert.equal(
      f.registry.getTravelers().length,
      0
    );

    assert.equal(
      f.registry.getTrackedSessionCount(),
      1
    );

    assert.equal(
      f.apply(await p.frame({
        sequence: 3,
        time: now + 60000
      })),
      'replay'
    );

    assert.equal(
      f.apply(await p.frame({
        sequence: 5,
        time: now + 60000
      })),
      'accepted'
    );
  }
);

test('Ownership freshness bounds visible occupancy',
  async () => {
    const f = await fixture();
    const p = await participant();

    assert.equal(
      f.apply(await p.frame(), 1000),
      'accepted'
    );

    f.advance(1000);

    assert.equal(
      f.registry.getTravelers().length,
      0
    );

    assert.equal(
      f.registry.getTrackedSessionCount(),
      1
    );
  }
);

test('Expired ownership cannot admit fresh statements',
  async () => {
    const f = await fixture();
    const p = await participant();

    assert.equal(
      f.apply(await p.frame(), 0),
      'expired'
    );
  }
);

test('Registry never evicts unexpired replay records',
  async () => {
    const f = await fixture(1);
    const a = await participant();
    const b = await participant();

    f.apply(await a.frame());

    f.advance(60000);

    assert.equal(
      f.apply(await b.frame({
        time: now + 60000
      })),
      'capacity'
    );

    assert.equal(
      f.registry.getTrackedSessionCount(),
      1
    );

    f.advance(120000);

    const c = await participant({
      credential: {
        expiresAt: now + 240000
      }
    });

    assert.equal(
      f.apply(await c.frame({
        time: now + 180000
      })),
      'accepted'
    );
  }
);

test('Concurrent sessions of the same account remain distinct',
  async () => {
    const f = await fixture();

    const a = await participant();
    const b = await participant();

    f.apply(await a.frame());

    f.apply(await b.frame({
      destination: personal
    }));

    assert.equal(
      f.registry.getTravelers().length,
      2
    );

    f.apply(await a.frame({
      sequence: 1,
      leave: true
    }));

    assert.equal(
      f.registry.getTravelers().length,
      1
    );

    assert.equal(
      f.registry.getTravelers()[0].joinId,
      b.credential.joinId
    );
  }
);

test('Identical FIDs across networks remain distinct',
  async () => {
    const f = await fixture();

    const a = await participant();

    const b = await participant({
      credential: {
        network: 'farcaster',
        proof: 'Synthetic SIWF'
      }
    });

    f.apply(await a.frame());
    f.apply(await b.frame());

    assert.equal(
      f.registry.getTravelers().length,
      2
    );
  }
);

test('Conflicting credential cannot replace existing session',
  async () => {
    const f = await fixture();

    const a = await participant();

    const b = await participant({
      key: a.key,
      credential: {
        signature: '0x' + 'ef'.repeat(65)
      }
    });

    f.apply(await a.frame());

    assert.equal(
      f.apply(await b.frame({
        sequence: 1,
        destination: personal
      })),
      'conflict'
    );

    assert.deepEqual(
      f.registry.getTravelers()[0].destination,
      atlas
    );
  }
);

test('Unknown cartridge destination is rejected',
  async () => {
    const f = await fixture();
    const p = await participant();

    assert.equal(
      f.apply(await p.frame({
        destination: {
          kind: 'cartridge',
          digest: '0'.repeat(64)
        }
      })),
      'ineligible'
    );

    assert.equal(
      f.registry.getTrackedSessionCount(),
      0
    );
  }
);

test('Unbranded authenticated frame copies are rejected',
  async () => {
    const f = await fixture();
    const p = await participant();

    const authenticated = await p.frame();

    assert.equal(
      f.apply({...authenticated}),
      'invalid'
    );
  }
);

test('Clock rollback cannot resurrect expired occupancy',
  async () => {
    const f = await fixture();
    const p = await participant();

    f.apply(await p.frame());

    f.advance(60000);

    assert.equal(
      f.registry.getTravelers().length,
      0
    );

    f.setTime(now);

    assert.equal(
      f.registry.getTravelers().length,
      0
    );
  }
);

test('Expired credential releases registry capacity',
  async () => {
    const f = await fixture();
    const p = await participant();

    f.apply(await p.frame());

    f.advance(180000);

    assert.equal(
      f.registry.getTrackedSessionCount(),
      0
    );

    assert.equal(
      f.registry.getTravelers().length,
      0
    );
  }
);

test('Closed registry clears all state and rejects updates',
  async () => {
    const f = await fixture();
    const p = await participant();
    const frame = await p.frame();

    f.apply(frame);

    f.registry.close();

    assert.equal(
      f.registry.getTravelers().length,
      0
    );

    assert.equal(
      f.registry.getTrackedSessionCount(),
      0
    );

    assert.equal(
      f.apply(frame),
      'closed'
    );
  }
);
