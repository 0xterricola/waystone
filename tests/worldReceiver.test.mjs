import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/world/receiver.ts';
      export * from './src/world/authorization.ts';
      export * from './src/world/credential.ts';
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
  createWorldReceiver,
  createWorldAuthorization,
  createWorldDestinationPolicy,
  encodeWorldCredential,
  verifyWorldCredential,
  atlasDestination,
  personalDestination
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;
const atlas = atlasDestination();

const personal = personalDestination({
  network: 'farcaster',
  fid: '42'
});

function deferred() {
  let resolve;

  const promise = new Promise(r => {
    resolve = r;
  });

  return {promise, resolve};
}

async function fixture(verifier = async c => c) {
  let time = now;
  let current = true;
  let calls = 0;

  const controller = new AbortController();

  const policy =
    await createWorldDestinationPolicy();

  const clock = () => time;

  const receiver = createWorldReceiver({
    policy,
    clock,
    signal: controller.signal,
    isCurrent: () => current,

    async verifyOwnership(c, signal) {
      calls++;

      return verifier(c, signal);
    }
  });

  async function participant(fid = '21024') {
    const key = await createSessionKey();

    const raw = {
      network: 'hypersnap',
      fid,
      publicKey: key.publicKey,
      joinId: key.challenge,
      issuedAt: now,
      expiresAt: now + 180000,
      proof: '0x' + 'ab'.repeat(20),
      signature: '0x' + 'cd'.repeat(65)
    };

    const bytes =
      encodeWorldCredential(raw, time);

    const credential =
      await verifyWorldCredential(
        bytes,
        async c => c,
        controller.signal,
        clock
      );

    return createWorldAuthorization(
      credential,
      key.privateKey,
      bytes,
      {
        policy,
        clock,
        signal: controller.signal,
        isCurrent: () => current
      }
    );
  }

  return {
    receiver,
    participant,
    controller,
    calls: () => calls,
    advance(ms) { time += ms; },
    invalidate() { current = false; },
    close() { controller.abort(); }
  };
}

test('Receiver admits authenticated occupancy',
  async () => {
    const f = await fixture();

    try {
      const p = await f.participant();

      assert.equal(
        await f.receiver.receive(
          await p.signOccupancy(atlas)
        ),
        'accepted'
      );

      assert.equal(
        f.receiver.getTravelers(atlas).length,
        1
      );

      assert.equal(f.calls(), 1);
    } finally {
      f.close();
    }
  }
);

test('Receiver caches ownership across transitions',
  async () => {
    const f = await fixture();

    try {
      const p = await f.participant();

      await f.receiver.receive(
        await p.signOccupancy(atlas)
      );

      f.advance(1000);

      assert.equal(
        await f.receiver.receive(
          await p.signOccupancy(personal)
        ),
        'accepted'
      );

      assert.equal(f.calls(), 1);
      assert.equal(
        f.receiver.getTravelers(atlas).length,
        0
      );
      assert.equal(
        f.receiver.getTravelers(personal).length,
        1
      );
    } finally {
      f.close();
    }
  }
);

test('Ownership cache expires without sliding renewal',
  async () => {
    const f = await fixture();

    try {
      const p = await f.participant();

      await f.receiver.receive(
        await p.signOccupancy(atlas)
      );

      f.advance(30000);

      await f.receiver.receive(
        await p.signOccupancy(atlas)
      );

      assert.equal(f.calls(), 1);

      f.advance(30000);

      assert.equal(
        f.receiver.getTravelers().length,
        0
      );

      assert.equal(
        await f.receiver.receive(
          await p.signOccupancy(atlas)
        ),
        'accepted'
      );

      assert.equal(f.calls(), 2);
    } finally {
      f.close();
    }
  }
);

test('Receiver rejects replay without new lookup',
  async () => {
    const f = await fixture();

    try {
      const p = await f.participant();

      const bytes =
        await p.signOccupancy(atlas);

      assert.equal(
        await f.receiver.receive(bytes),
        'accepted'
      );

      assert.equal(
        await f.receiver.receive(bytes),
        'replay'
      );

      assert.equal(f.calls(), 1);
    } finally {
      f.close();
    }
  }
);

test('Receiver admits departure and rejects old occupancy',
  async () => {
    const f = await fixture();

    try {
      const p = await f.participant();

      const old =
        await p.signOccupancy(atlas);

      await f.receiver.receive(old);

      assert.equal(
        await f.receiver.receive(
          await p.signDeparture()
        ),
        'accepted'
      );

      assert.equal(
        await f.receiver.receive(old),
        'departed'
      );

      assert.equal(
        f.receiver.getTravelers().length,
        0
      );
    } finally {
      f.close();
    }
  }
);

test('Malformed frames never reach ownership verification',
  async () => {
    const f = await fixture();

    try {
      for (const bytes of [
        new Uint8Array(),
        new Uint8Array(16385),
        new TextEncoder().encode('{}')
      ]) {
        assert.equal(
          await f.receiver.receive(bytes),
          'invalid'
        );
      }

      assert.equal(f.calls(), 0);
    } finally {
      f.close();
    }
  }
);

test('Forged statement signature never reaches ownership',
  async () => {
    const f = await fixture();

    try {
      const p = await f.participant();

      const bytes =
        await p.signOccupancy(atlas);

      const wire = JSON.parse(
        new TextDecoder().decode(bytes)
      );

      wire[3][9] = 99;

      assert.equal(
        await f.receiver.receive(
          new TextEncoder().encode(
            JSON.stringify(wire)
          )
        ),
        'invalid'
      );

      assert.equal(f.calls(), 0);
    } finally {
      f.close();
    }
  }
);

test('Receiver bounds concurrent verification',
  async () => {
    const gate = deferred();

    const f = await fixture(async c => {
      await gate.promise;

      return c;
    });

    try {
      const frames = [];

      for (let i = 0; i < 5; i++) {
        const p = await f.participant(
          String(100 + i)
        );

        frames.push(
          await p.signOccupancy(atlas)
        );
      }

      const pending = frames.slice(0, 4)
        .map(bytes => f.receiver.receive(bytes));

      assert.equal(
        await f.receiver.receive(frames[4]),
        'busy'
      );

      gate.resolve();

      assert.deepEqual(
        await Promise.all(pending),
        Array(4).fill('accepted')
      );

      assert.equal(f.calls(), 4);
    } finally {
      gate.resolve();
      f.close();
    }
  }
);

test('Concurrent identical credentials share admission boundary',
  async () => {
    const gate = deferred();
    const entered = deferred();

    const f = await fixture(async c => {
      entered.resolve();

      await gate.promise;

      return c;
    });

    try {
      const p = await f.participant();

      const a = await p.signOccupancy(atlas);
      const b = await p.signOccupancy(personal);

      const pending = f.receiver.receive(a);

      await entered.promise;

      assert.equal(
        await f.receiver.receive(b),
        'busy'
      );

      assert.equal(f.calls(), 1);

      gate.resolve();

      assert.equal(await pending, 'accepted');

      assert.equal(
        await f.receiver.receive(b),
        'accepted'
      );

      assert.equal(f.calls(), 1);
    } finally {
      gate.resolve();
      f.close();
    }
  }
);

test('Receiver limits distinct ownership lookups per window',
  async () => {
    const f = await fixture();

    try {
      for (let i = 0; i < 24; i++) {
        const p = await f.participant(
          String(100 + i)
        );

        assert.equal(
          await f.receiver.receive(
            await p.signOccupancy(atlas)
          ),
          'accepted'
        );
      }

      const extra =
        await f.participant('999');

      assert.equal(
        await f.receiver.receive(
          await extra.signOccupancy(atlas)
        ),
        'limited'
      );

      assert.equal(f.calls(), 24);

      f.advance(10000);

      assert.equal(
        await f.receiver.receive(
          await extra.signOccupancy(atlas)
        ),
        'accepted'
      );

      assert.equal(f.calls(), 25);
    } finally {
      f.close();
    }
  }
);

test('Failed ownership verification is never cached',
  async () => {
    const f = await fixture(async c => ({
      ...c,
      fid: '999'
    }));

    try {
      const p = await f.participant();

      for (let i = 0; i < 2; i++) {
        assert.equal(
          await f.receiver.receive(
            await p.signOccupancy(atlas)
          ),
          'invalid'
        );
      }

      assert.equal(f.calls(), 2);
      assert.equal(
        f.receiver.getTravelers().length,
        0
      );
    } finally {
      f.close();
    }
  }
);

test('Closing receiver invalidates pending verification',
  async () => {
    const gate = deferred();
    const entered = deferred();

    const f = await fixture(async c => {
      entered.resolve();

      await gate.promise;

      return c;
    });

    const p = await f.participant();

    const bytes =
      await p.signOccupancy(atlas);

    const pending = f.receiver.receive(bytes);

    await entered.promise;

    f.receiver.close();

    gate.resolve();

    assert.equal(await pending, 'cancelled');

    assert.equal(
      f.receiver.getTravelers().length,
      0
    );

    assert.equal(
      await f.receiver.receive(bytes),
      'closed'
    );

    f.close();
  }
);

test('Identity invalidation clears visible remote occupancy',
  async () => {
    const f = await fixture();

    try {
      const p = await f.participant();

      await f.receiver.receive(
        await p.signOccupancy(atlas)
      );

      f.invalidate();

      assert.equal(
        f.receiver.getTravelers().length,
        0
      );
    } finally {
      f.close();
    }
  }
);

test('Ownership freshness begins when lookup starts',
  async () => {
    const gate = deferred();
    const entered = deferred();

    const f = await fixture(async c => {
      entered.resolve();

      await gate.promise;

      return c;
    });

    try {
      const p = await f.participant();

      const pending = f.receiver.receive(
        await p.signOccupancy(atlas)
      );

      await entered.promise;

      f.advance(5000);

      gate.resolve();

      assert.equal(await pending, 'accepted');

      f.advance(54000);

      assert.equal(
        await f.receiver.receive(
          await p.signOccupancy(atlas)
        ),
        'accepted'
      );

      assert.equal(f.calls(), 1);

      f.advance(1000);

      assert.equal(
        f.receiver.getTravelers().length,
        0
      );
    } finally {
      gate.resolve();
      f.close();
    }
  }
);
