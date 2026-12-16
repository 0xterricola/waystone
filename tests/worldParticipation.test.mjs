import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/world/participation.ts';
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
  createWorldParticipation
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

function deferred() {
  let resolve;

  const promise = new Promise(r => {
    resolve = r;
  });

  return {promise, resolve};
}

function fixture() {
  const now = 1800000000000;

  let time = now;
  let identityCurrent = true;
  let authorityActive = true;
  let approvals = 0;
  let starts = 0;
  let departures = 0;
  let closes = 0;
  let phase = 'idle';
  let destination = null;
  let observer;
  let request;

  const moves = [];

  const session = {
    identity: {
      network: 'hypersnap',
      fid: '21024'
    },
    expiresAt: now + 180000
  };

  const authorization = {
    credential: {
      ...session.identity,
      expiresAt: session.expiresAt
    },

    isActive: () => authorityActive,

    dispose() {
      authorityActive = false;
    }
  };

  const engine = {
    async start(value) {
      starts++;

      assert.equal(request.isCurrent(), true);

      destination = value;
      phase = 'active';

      observer();
    },

    setDestination(value) {
      assert.equal(request.isCurrent(), true);

      destination = value;
      moves.push(value);

      observer();
    },

    getSnapshot() {
      return {
        phase,
        destination,
        travelers: []
      };
    },

    async leave() {
      assert.equal(request.isCurrent(), true);
      assert.equal(authorityActive, true);

      departures++;
      phase = 'closed';
    },

    async close() {
      closes++;
      phase = 'closed';
    }
  };

  const options = {
    clock: () => time,

    isSessionCurrent: candidate =>
      identityCurrent && candidate === session,

    async createEngine(auth, context, onChange) {
      assert.equal(auth, authorization);

      request = context;
      observer = onChange;

      return engine;
    }
  };

  const participation =
    createWorldParticipation(options);

  async function approve(context) {
    approvals++;

    assert.equal(
      context.publicDisclosureAccepted,
      true
    );

    assert.equal(context.isCurrent(), true);

    return authorization;
  }

  return {
    participation,
    authorization,
    options,
    session,
    approve,
    moves,

    begin(consent = true) {
      return participation.begin(
        session,
        consent,
        approve
      );
    },

    snapshot() {
      return participation.getSnapshot();
    },

    counts() {
      return {
        approvals,
        starts,
        departures,
        closes
      };
    },

    invalidate() {
      identityCurrent = false;
    },

    expire() {
      time = session.expiresAt;
    },

    disconnect() {
      phase = 'failed';
      observer();
    }
  };
}

test('Participation requires explicit disclosure consent',
  async () => {
    const f = fixture();

    await assert.rejects(f.begin(false));

    assert.equal(f.counts().approvals, 0);
    assert.equal(f.snapshot().stage, 'offline');
  }
);

test('Participation starts only after dedicated approval',
  async () => {
    const f = fixture();

    await f.begin();

    assert.equal(f.counts().approvals, 1);
    assert.equal(f.counts().starts, 1);
    assert.equal(f.snapshot().stage, 'active');

    assert.equal(
      f.snapshot().world.destination.kind,
      'atlas'
    );

    await f.participation.dispose();
  }
);

test('Concurrent approval attempts are rejected',
  async () => {
    const f = fixture();

    const pending = f.begin();

    await assert.rejects(f.begin());

    await pending;

    assert.equal(f.counts().approvals, 1);

    await f.participation.dispose();
  }
);

test('Cancelled wallet approval cannot start participation',
  async () => {
    const f = fixture();
    const gate = deferred();

    const pending = f.participation.begin(
      f.session,
      true,
      async () => {
        await gate.promise;
        return f.authorization;
      }
    );

    const rejection = assert.rejects(pending);

    await f.participation.cancel();

    gate.resolve();

    await rejection;

    assert.equal(f.counts().starts, 0);

    assert.equal(
      f.authorization.isActive(),
      false
    );

    assert.equal(f.snapshot().stage, 'offline');
  }
);

test('Unsupported navigation cancels pending approval',
  async () => {
    const f = fixture();
    const gate = deferred();

    const pending = f.participation.begin(
      f.session,
      true,
      async () => {
        await gate.promise;
        return f.authorization;
      }
    );

    const rejection = assert.rejects(pending);

    await f.participation.navigate({
      kind: 'tavern'
    });

    gate.resolve();

    await rejection;

    assert.equal(f.counts().starts, 0);
    assert.equal(f.snapshot().stage, 'offline');
  }
);

test('Explicit personal world navigation updates occupancy',
  async () => {
    const f = fixture();

    await f.begin();

    await f.participation.navigate({
      kind: 'personal',
      identity: {
        network: 'farcaster',
        fid: '42'
      }
    });

    assert.deepEqual(f.moves, [{
      kind: 'personal',
      network: 'farcaster',
      fid: '42'
    }]);

    await f.participation.dispose();
  }
);

test('Utility screens retain advertised destination',
  async () => {
    const f = fixture();

    await f.begin();

    for (const kind of [
      'inventory',
      'exchange',
      'menu'
    ]) {
      await f.participation.navigate({kind});
    }

    assert.equal(f.moves.length, 0);
    assert.equal(f.snapshot().stage, 'active');

    await f.participation.dispose();
  }
);

test('Entering Tavern gracefully ends World participation',
  async () => {
    const f = fixture();

    await f.begin();

    await f.participation.navigate({
      kind: 'tavern'
    });

    assert.equal(f.counts().departures, 1);
    assert.equal(f.counts().closes, 1);
    assert.equal(f.snapshot().stage, 'offline');
    assert.equal(f.snapshot().world, null);
  }
);

test('Account change cancels without signing departure',
  async () => {
    const f = fixture();

    await f.begin();

    f.invalidate();

    assert.equal(f.snapshot().world, null);

    await f.participation.reconcile();

    assert.equal(f.counts().departures, 0);
    assert.equal(f.counts().closes, 1);
    assert.equal(f.snapshot().stage, 'offline');
  }
);

test('Expired account invalidates participation',
  async () => {
    const f = fixture();

    await f.begin();

    f.expire();

    await f.participation.reconcile();

    assert.equal(f.snapshot().world, null);
    assert.equal(f.snapshot().stage, 'offline');
  }
);

test('Connection failure clears visible world state',
  async () => {
    const f = fixture();

    await f.begin();

    f.disconnect();

    await new Promise(resolve =>
      setTimeout(resolve, 0)
    );

    assert.equal(f.snapshot().stage, 'failed');
    assert.equal(f.snapshot().world, null);

    assert.equal(
      f.authorization.isActive(),
      false
    );
  }
);

test('Explicit leave closes authority and transport',
  async () => {
    const f = fixture();

    await f.begin();

    await f.participation.leave();

    assert.equal(f.counts().departures, 1);
    assert.equal(f.counts().closes, 1);
    assert.equal(f.snapshot().world, null);

    assert.equal(
      f.authorization.isActive(),
      false
    );
  }
);

test('Disposed controller cannot authorize again',
  async () => {
    const f = fixture();

    await f.participation.dispose();

    await assert.rejects(f.begin());

    assert.equal(f.counts().approvals, 0);
  }
);

test('Cancelled engine creation cannot start a late connection',
  async () => {
    const f = fixture();

    const entered = deferred();
    const release = deferred();

    let starts = 0;
    let closes = 0;

    f.options.createEngine = async () => {
      entered.resolve();

      await release.promise;

      return {
        async start() {
          starts++;
        },

        async close() {
          closes++;
        }
      };
    };

    const pending = f.begin();

    const rejected = assert.rejects(pending);

    await entered.promise;

    await f.participation.cancel();

    release.resolve();

    await rejected;

    assert.equal(starts, 0);
    assert.equal(closes, 1);

    assert.equal(
      f.authorization.isActive(),
      false
    );

    assert.equal(
      f.snapshot().stage,
      'offline'
    );
  }
);

test('Participation exposes unconfirmed engine cleanup',
  async () => {
    const f = fixture();

    const original = f.options.createEngine;

    f.options.createEngine = async (...args) => {
      const engine = await original(...args);

      return {
        ...engine,

        async close() {
          throw new Error('Synthetic cleanup failure');
        }
      };
    };

    await f.begin();

    await assert.rejects(
      () => f.participation.cancel(),
      /Synthetic cleanup failure/
    );

    assert.equal(
      f.snapshot().stage,
      'failed'
    );

    assert.equal(
      f.snapshot().world,
      null
    );

    assert.equal(
      f.authorization.isActive(),
      false
    );
  }
);
