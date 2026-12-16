import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/world/authorization.ts';
      export * from './src/world/credential.ts';
      export * from './src/world/locationFrame.ts';
      export * from './src/world/destination.ts';
      export * from './src/auth/identity.ts';

      export {
        encodeTavernCredential,
        verifyTavernCredential
      } from './src/tavern/credential.ts';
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
  createWorldAuthorization,
  createWorldDestinationPolicy,
  encodeWorldCredential,
  verifyWorldCredential,
  verifyWorldLocationFrame,
  encodeTavernCredential,
  verifyTavernCredential,
  atlasDestination,
  personalDestination
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;
const ownership = async credential => credential;

async function fixture() {
  const key = await createSessionKey();

  const raw = {
    network: 'hypersnap',
    fid: '21024',
    publicKey: key.publicKey,
    joinId: key.challenge,
    issuedAt: now,
    expiresAt: now + 180000,
    proof: '0x' + 'ab'.repeat(20),
    signature: '0x' + 'cd'.repeat(65)
  };

  let time = now;
  let current = true;

  const controller = new AbortController();
  const clock = () => time;

  const bytes = encodeWorldCredential(raw, now);

  const credential = await verifyWorldCredential(
    bytes,
    ownership,
    controller.signal,
    clock
  );

  const context = {
    signal: controller.signal,
    isCurrent: () => current,
    clock,
    policy: await createWorldDestinationPolicy()
  };

  return {
    raw,
    key,
    bytes,
    credential,
    context,
    controller,

    setTime(value) {
      time = value;
    },

    invalidate() {
      current = false;
    },

    create(overrides = {}) {
      return createWorldAuthorization(
        overrides.credential ?? credential,
        overrides.key ?? key.privateKey,
        overrides.bytes ?? bytes,
        context
      );
    },

    verify(payload) {
      return verifyWorldLocationFrame(
        payload,
        ownership,
        new AbortController().signal,
        clock
      );
    }
  };
}

test('World authority signs authenticated occupancy',
  async () => {
    const f = await fixture();
    const auth = await f.create();

    try {
      const frame = await f.verify(
        await auth.signOccupancy(
          atlasDestination()
        )
      );

      assert.equal(frame.statement.sequence, 0);
      assert.equal(frame.statement.fid, '21024');
      assert.equal(
        frame.statement.state.destination.kind,
        'atlas'
      );
      assert.equal(auth.isActive(), true);
    } finally {
      auth.dispose();
    }
  }
);

test('World authority allocates monotonic sequences',
  async () => {
    const f = await fixture();
    const auth = await f.create();

    try {
      for (let i = 0; i < 3; i++) {
        const frame = await f.verify(
          await auth.signOccupancy(
            personalDestination({
              network: 'farcaster',
              fid: String(i + 1)
            })
          )
        );

        assert.equal(frame.statement.sequence, i);
      }
    } finally {
      auth.dispose();
    }
  }
);

test('World authority rejects ineligible destinations',
  async () => {
    const f = await fixture();
    const auth = await f.create();

    try {
      await assert.rejects(() =>
        auth.signOccupancy({
          kind: 'cartridge',
          digest: '0'.repeat(64)
        })
      );

      const frame = await f.verify(
        await auth.signOccupancy(
          atlasDestination()
        )
      );

      assert.equal(frame.statement.sequence, 0);
    } finally {
      auth.dispose();
    }
  }
);

test('Departure permanently disposes local authority',
  async () => {
    const f = await fixture();
    const auth = await f.create();

    const frame = await f.verify(
      await auth.signDeparture()
    );

    assert.equal(
      frame.statement.state.kind,
      'leave'
    );

    assert.equal(auth.isActive(), false);

    await assert.rejects(() =>
      auth.signOccupancy(atlasDestination())
    );

    await assert.rejects(() =>
      auth.signDeparture()
    );
  }
);

test('Concurrent signing requests are rejected',
  async () => {
    const f = await fixture();
    const auth = await f.create();

    try {
      const pending = auth.signOccupancy(
        atlasDestination()
      );

      await assert.rejects(() =>
        auth.signOccupancy(
          atlasDestination()
        )
      );

      const first = await f.verify(
        await pending
      );

      assert.equal(first.statement.sequence, 0);

      const second = await f.verify(
        await auth.signOccupancy(
          atlasDestination()
        )
      );

      assert.equal(second.statement.sequence, 1);
    } finally {
      auth.dispose();
    }
  }
);

test('World authority rejects Tavern credential brands',
  async () => {
    const f = await fixture();

    const bytes = encodeTavernCredential(
      f.raw, now
    );

    const credential = await verifyTavernCredential(
      bytes,
      ownership,
      f.context.signal,
      f.context.clock
    );

    await assert.rejects(() =>
      f.create({credential, bytes})
    );
  }
);

test('World authority rejects mismatched credential bytes',
  async () => {
    const f = await fixture();

    const bytes = encodeWorldCredential({
      ...f.raw,
      signature: '0x' + 'ef'.repeat(65)
    }, now);

    await assert.rejects(() =>
      f.create({bytes})
    );
  }
);

test('Foreign session key cannot produce an accepted frame',
  async () => {
    const f = await fixture();
    const foreign = await createSessionKey();

    const auth = await f.create({
      key: foreign.privateKey
    });

    await assert.rejects(() =>
      auth.signOccupancy(atlasDestination())
    );

    assert.equal(auth.isActive(), false);
  }
);

test('Identity invalidation disables signing',
  async () => {
    const f = await fixture();
    const auth = await f.create();

    f.invalidate();

    await assert.rejects(() =>
      auth.signOccupancy(atlasDestination())
    );

    assert.equal(auth.isActive(), false);
  }
);

test('Abort during signing cannot release a frame',
  async () => {
    const f = await fixture();
    const auth = await f.create();

    const pending = auth.signOccupancy(
      atlasDestination()
    );

    f.controller.abort();

    await assert.rejects(pending);

    assert.equal(auth.isActive(), false);
  }
);

test('Statement lifetime cannot exceed credential expiration',
  async () => {
    const f = await fixture();
    const auth = await f.create();

    try {
      f.setTime(now + 170000);

      const frame = await f.verify(
        await auth.signOccupancy(
          atlasDestination()
        )
      );

      assert.equal(
        frame.statement.expiresAt,
        now + 180000
      );

      f.setTime(now + 180000);

      await assert.rejects(() =>
        auth.signOccupancy(atlasDestination())
      );

      assert.equal(auth.isActive(), false);
    } finally {
      auth.dispose();
    }
  }
);

test('Mutable destinations are snapshotted before signing',
  async () => {
    const f = await fixture();
    const auth = await f.create();

    try {
      const destination = {
        kind: 'personal',
        network: 'farcaster',
        fid: '42'
      };

      const pending = auth.signOccupancy(
        destination
      );

      destination.fid = '99';

      const frame = await f.verify(
        await pending
      );

      assert.equal(
        frame.statement.state.destination.fid,
        '42'
      );
    } finally {
      auth.dispose();
    }
  }
);

test('World authority preserves issuance ordering on clock rollback',
  async () => {
    const f = await fixture();
    const auth = await f.create();

    try {
      f.setTime(now + 1000);

      const first = await f.verify(
        await auth.signOccupancy(
          atlasDestination()
        )
      );

      f.setTime(now + 500);

      const second = await f.verify(
        await auth.signOccupancy(
          atlasDestination()
        )
      );

      assert.equal(
        second.statement.issuedAt,
        first.statement.issuedAt
      );

      assert.equal(second.statement.sequence, 1);
    } finally {
      auth.dispose();
    }
  }
);

test('Explicit disposal prevents future signing',
  async () => {
    const f = await fixture();
    const auth = await f.create();

    auth.dispose();
    auth.dispose();

    assert.equal(auth.isActive(), false);

    await assert.rejects(() =>
      auth.signOccupancy(atlasDestination())
    );
  }
);

test('One credential cannot issue multiple signing authorities',
  async () => {
    const f = await fixture();

    const first = await f.create();

    try {
      await assert.rejects(
        () => f.create(),
        /authority issuance unavailable/
      );

      assert.equal(first.isActive(), true);

      const frame = await f.verify(
        await first.signOccupancy(
          atlasDestination()
        )
      );

      assert.equal(frame.statement.sequence, 0);
    } finally {
      first.dispose();
    }
  }
);

test('Disposal cannot reset authority issuance or sequence state',
  async () => {
    const f = await fixture();

    const auth = await f.create();

    await auth.signOccupancy(
      atlasDestination()
    );

    auth.dispose();

    await assert.rejects(
      () => f.create(),
      /authority issuance unavailable/
    );
  }
);

test('Concurrent authority issuance admits exactly one owner',
  async () => {
    const f = await fixture();

    const results = await Promise.allSettled([
      f.create(),
      f.create()
    ]);

    const accepted = results.filter(
      result => result.status === 'fulfilled'
    );

    const rejected = results.filter(
      result => result.status === 'rejected'
    );

    try {
      assert.equal(accepted.length, 1);
      assert.equal(rejected.length, 1);

      assert.match(
        rejected[0].reason.message,
        /authority issuance unavailable/
      );

      const frame = await f.verify(
        await accepted[0].value.signOccupancy(
          atlasDestination()
        )
      );

      assert.equal(frame.statement.sequence, 0);
    } finally {
      for (const result of accepted) {
        result.value.dispose();
      }
    }
  }
);
