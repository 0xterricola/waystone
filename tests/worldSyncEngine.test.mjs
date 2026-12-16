import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/world/syncEngine.ts';
      export * from './src/network/transportOwnership.ts';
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
  createWorldSyncEngine,
  createWorldAuthorization,
  createWorldDestinationPolicy,
  createSessionKey,
  encodeWorldCredential,
  verifyWorldCredential,
  atlasDestination,
  personalDestination
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

let runtimeId = 0;

async function independentRuntime() {
  return import(
    'data:text/javascript;base64,' +
    Buffer.from(
      compiled.outputFiles[0].text +
      '\n// runtime ' + runtimeId++
    ).toString('base64')
  );
}

const now = 1800000000000;
const atlas = atlasDestination();

const personal = personalDestination({
  network: 'farcaster',
  fid: '42'
});

async function until(predicate) {
  for (let i = 0; i < 200; i++) {
    if (predicate()) return;

    await new Promise(r => setTimeout(r, 2));
  }

  assert.fail('Expected synchronization did not occur');
}

async function fixture(t) {
  let time = now;

  const clock = () => time;

  const policy =
    await createWorldDestinationPolicy();

  const endpoints = new Set();
  const engines = [];

  t.after(async () => {
    await Promise.allSettled(
      engines.map(engine => engine.close())
    );
  });

  async function participant(fid, behavior = {}) {
    const {
      createWorldSyncEngine,
      createWorldAuthorization,
      verifyWorldCredential,
      isTransportOccupied,
      acquireTransportOwnership,
      releaseTransportOwnership
    } = await independentRuntime();

    const controller = new AbortController();
    const key = await createSessionKey();

    const bytes = encodeWorldCredential({
      network: 'hypersnap',
      fid,
      publicKey: key.publicKey,
      joinId: key.challenge,
      issuedAt: time,
      expiresAt: time + 180000,
      proof: '0x' + 'ab'.repeat(20),
      signature: '0x' + 'cd'.repeat(65)
    }, time);

    const credential = await verifyWorldCredential(
      bytes,
      async c => c,
      controller.signal,
      clock
    );

    const authorization =
      await createWorldAuthorization(
        credential,
        key.privateKey,
        bytes,
        {
          policy,
          clock,
          signal: controller.signal,
          isCurrent: () => true
        }
      );

    const sent = [];
    let endpoint = null;
    let connectionLost;
    let closes = 0;

    const transport = {
      async connect(receive, signal, onConnectionLost) {
        connectionLost = onConnectionLost;
        signal.throwIfAborted();

        endpoint = receive;
        endpoints.add(receive);

        await behavior.connect?.(signal);
      },

      async send(payload, signal) {
        signal.throwIfAborted();

        sent.push(new Uint8Array(payload));

        const result =
          await behavior.send?.(payload, signal)
          ?? 'accepted';

        signal.throwIfAborted();

        if (result === 'accepted') {
          for (const receive of endpoints) {
            receive(new Uint8Array(payload));
          }
        }

        return result;
      },

      async close() {
        closes++;

        endpoints.delete(endpoint);

        await behavior.close?.();
      }
    };

    const engineOptions = {
      authorization,
      transport,
      verifyOwnership: async c => c,
      policy,
      clock,
      signal: controller.signal,
      isCurrent: () => true
    };

    const engine =
      createWorldSyncEngine(engineOptions);

    engines.push(engine);

    return {
      engine,
      engineOptions,
      createWorldSyncEngine,
      isTransportOccupied,
      acquireTransportOwnership,
      releaseTransportOwnership,
      controller,
      sent,
      closes: () => closes,
      disconnect: () => connectionLost?.(),
      snapshot: () => engine.getSnapshot()
    };
  }

  return {
    participant,
    advance(ms) { time += ms; }
  };
}

test('Independent travelers discover shared Atlas occupancy',
  async t => {
    const f = await fixture(t);

    const a = await f.participant('100');
    const b = await f.participant('200');

    await a.engine.start(atlas);
    await b.engine.start(atlas);

    await until(() =>
      a.snapshot().travelers.length === 1
    );

    f.advance(20000);

    await a.engine.pulse();

    await until(() =>
      b.snapshot().travelers.length === 1
    );

    assert.equal(
      a.snapshot().travelers[0].fid,
      '200'
    );

    assert.equal(
      b.snapshot().travelers[0].fid,
      '100'
    );
  }
);

test('Different destinations isolate visible occupancy',
  async t => {
    const f = await fixture(t);

    const a = await f.participant('100');
    const b = await f.participant('200');

    await a.engine.start(atlas);
    await b.engine.start(personal);

    f.advance(20000);

    await a.engine.pulse();
    await b.engine.pulse();

    assert.equal(a.snapshot().travelers.length, 0);
    assert.equal(b.snapshot().travelers.length, 0);

    b.engine.setDestination(atlas);

    f.advance(1000);

    await b.engine.pulse();

    await until(() =>
      a.snapshot().travelers.length === 1 &&
      b.snapshot().travelers.length === 1
    );
  }
);

test('Rapid transitions coalesce within publication interval',
  async t => {
    const f = await fixture(t);
    const p = await f.participant('100');

    await p.engine.start(atlas);

    p.engine.setDestination(personal);

    const latest = personalDestination({
      network: 'hypersnap',
      fid: '999'
    });

    p.engine.setDestination(latest);

    assert.equal(p.sent.length, 1);

    f.advance(1000);

    await p.engine.pulse();

    assert.equal(p.sent.length, 2);

    assert.deepEqual(
      p.snapshot().lastAcceptedDestination,
      latest
    );
  }
);

test('Heartbeat refresh occurs at twenty-second interval',
  async t => {
    const f = await fixture(t);
    const p = await f.participant('100');

    await p.engine.start(atlas);

    f.advance(19999);

    await p.engine.pulse();

    assert.equal(p.sent.length, 1);

    f.advance(1);

    await p.engine.pulse();

    assert.equal(p.sent.length, 2);
  }
);

test('Ambiguous delivery does not immediately retry',
  async t => {
    const f = await fixture(t);

    const p = await f.participant('100', {
      send: async () => 'unknown'
    });

    await p.engine.start(atlas);

    assert.equal(p.snapshot().delivery, 'unknown');
    assert.equal(p.snapshot().lastAcceptedDestination, null);

    f.advance(1000);

    await p.engine.pulse();

    assert.equal(p.sent.length, 1);

    f.advance(19000);

    await p.engine.pulse();

    assert.equal(p.sent.length, 2);

    const sequence = bytes => JSON.parse(
      new TextDecoder().decode(bytes)
    )[3][9];

    assert.equal(sequence(p.sent[0]), 0);
    assert.equal(sequence(p.sent[1]), 1);
  }
);

test('Signed departure clears remote occupancy',
  async t => {
    const f = await fixture(t);

    const a = await f.participant('100');
    const b = await f.participant('200');

    await a.engine.start(atlas);
    await b.engine.start(atlas);

    await until(() =>
      a.snapshot().travelers.length === 1
    );

    assert.equal(
      await b.engine.leave(),
      'accepted'
    );

    await until(() =>
      a.snapshot().travelers.length === 0
    );

    assert.equal(b.snapshot().phase, 'closed');
    assert.equal(b.closes(), 1);
  }
);

test('Abandoned remote occupancy expires automatically',
  async t => {
    const f = await fixture(t);

    const a = await f.participant('100');
    const b = await f.participant('200');

    await a.engine.start(atlas);
    await b.engine.start(atlas);

    await until(() =>
      a.snapshot().travelers.length === 1
    );

    await b.engine.close();

    f.advance(60000);

    assert.equal(
      a.snapshot().travelers.length,
      0
    );
  }
);

test('Custom cartridge destinations cannot be advertised',
  async t => {
    const f = await fixture(t);
    const p = await f.participant('100');

    await p.engine.start(atlas);

    assert.throws(() =>
      p.engine.setDestination({
        kind: 'cartridge',
        digest: '0'.repeat(64)
      })
    );

    assert.equal(p.sent.length, 1);
    assert.deepEqual(p.snapshot().destination, atlas);
  }
);

test('One authorization cannot create multiple engines',
  async t => {
    const f = await fixture(t);
    const p = await f.participant('100');

    assert.throws(() =>
      p.createWorldSyncEngine(p.engineOptions)
    );
  }
);

test('Cancellation clears engine state and prevents publication',
  async t => {
    const f = await fixture(t);
    const p = await f.participant('100');

    await p.engine.start(atlas);

    p.controller.abort();

    await p.engine.close();

    f.advance(20000);

    await p.engine.pulse();

    assert.equal(p.sent.length, 1);
    assert.equal(p.snapshot().phase, 'closed');
    assert.equal(p.snapshot().destination, null);
    assert.equal(p.snapshot().travelers.length, 0);
    assert.equal(p.closes(), 1);
  }
);

test('Credential expiration terminates participation',
  async t => {
    const f = await fixture(t);
    const p = await f.participant('100');

    await p.engine.start(atlas);

    f.advance(180000);

    await p.engine.pulse();

    assert.equal(p.snapshot().phase, 'closed');
    assert.equal(p.sent.length, 1);
  }
);

test('Transport failure closes session authority',
  async t => {
    const f = await fixture(t);

    const p = await f.participant('100', {
      send: async () => {
        throw new Error('Synthetic transport failure');
      }
    });

    await assert.rejects(() =>
      p.engine.start(atlas)
    );

    assert.equal(p.snapshot().phase, 'failed');

    assert.equal(
      p.engineOptions.authorization.isActive(),
      false
    );

    assert.equal(p.closes(), 1);
  }
);

test('Connection loss immediately invalidates World participation',
  async t => {
    const f = await fixture(t);
    const p = await f.participant('100');

    await p.engine.start(atlas);

    p.disconnect();

    assert.equal(p.snapshot().phase, 'failed');
    assert.equal(p.snapshot().destination, null);
    assert.equal(p.snapshot().travelers.length, 0);

    assert.equal(
      p.engineOptions.authorization.isActive(),
      false
    );

    await p.engine.close();

    assert.equal(p.closes(), 1);
  }
);

test('Connection loss prevents subsequent occupancy publication',
  async t => {
    const f = await fixture(t);
    const p = await f.participant('100');

    await p.engine.start(atlas);

    p.disconnect();

    f.advance(20000);

    await p.engine.pulse();

    assert.equal(p.sent.length, 1);

    assert.throws(() =>
      p.engine.setDestination(personal)
    );
  }
);

test('World retains ownership until transport cleanup completes',
  async t => {
    const f = await fixture(t);

    let complete;

    const gate = new Promise(resolve => {
      complete = resolve;
    });

    const p = await f.participant('100', {
      close: () => gate
    });

    try {
      await p.engine.start(atlas);

      assert.equal(
        p.isTransportOccupied(),
        true
      );

      const closing = p.engine.close();

      assert.equal(
        p.isTransportOccupied(),
        true
      );

      assert.throws(() =>
        p.acquireTransportOwnership({}, 'tavern')
      );

      complete();

      await closing;

      assert.equal(
        p.isTransportOccupied(),
        false
      );

      const next = {};

      p.acquireTransportOwnership(next, 'tavern');

      assert.equal(
        p.releaseTransportOwnership(next),
        true
      );
    } finally {
      complete();
    }
  }
);

test('Unconfirmed cleanup permanently retains ownership',
  async t => {
    const f = await fixture(t);

    const p = await f.participant('100', {
      close: async () => {
        throw new Error('Synthetic cleanup failure');
      }
    });

    await p.engine.start(atlas);

    await assert.rejects(
      () => p.engine.close(),
      /Synthetic cleanup failure/
    );

    assert.equal(
      p.isTransportOccupied(),
      true
    );

    assert.equal(
      p.snapshot().phase,
      'failed'
    );

    assert.equal(
      p.engineOptions.authorization.isActive(),
      false
    );

    assert.throws(() =>
      p.acquireTransportOwnership({}, 'tavern')
    );

    await assert.rejects(
      () => p.engine.close(),
      /Synthetic cleanup failure/
    );

    assert.equal(p.closes(), 1);
  }
);

test('Existing Tavern ownership prevents World connection',
  async t => {
    const f = await fixture(t);

    const p = await f.participant('100');

    const tavern = {};

    p.acquireTransportOwnership(
      tavern,
      'tavern'
    );

    try {
      await assert.rejects(
        () => p.engine.start(atlas),
        /transport already occupied/
      );

      assert.equal(p.sent.length, 0);

      assert.equal(
        p.isTransportOccupied(),
        true
      );

      assert.equal(
        p.engineOptions.authorization.isActive(),
        false
      );
    } finally {
      assert.equal(
        p.releaseTransportOwnership(tavern),
        true
      );
    }
  }
);
