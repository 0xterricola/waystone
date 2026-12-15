import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/tavern/wakuBackend.ts';
      export * from './src/tavern/transport.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  bundle: true,
  platform: 'browser',
  format: 'esm',
  external: ['@waku/sdk'],
  write: false,
  logLevel: 'silent'
});

const {
  createWakuBackend,
  createTavernTransport,
  TAVERN_CONTENT_TOPIC,
  TAVERN_CLUSTER_ID
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text).toString('base64')
);

function fixture(experiment) {
  const calls = [];
  const received = [];
  const pushes = [];

  let callback;
  let options;
  let loads = 0;
  let connected = true;
  let subscribeResult = true;
  let pushResult = { successes: [{}], failures: [] };

  const pubsubTopic = '/waku/2/rs/1/3';

  const node = {
    events: new EventTarget(),

    async start() {
      calls.push('start');
    },

    async stop() {
      calls.push('stop');
    },

    async waitForPeers(protocols, timeout) {
      calls.push(['wait', protocols, timeout]);
    },

    isConnected() {
      return connected;
    },

    createEncoder(params) {
      calls.push(['encoder', params]);

      return {
        ...params,
        pubsubTopic
      };
    },

    createDecoder(params) {
      calls.push(['decoder', params]);

      return {
        ...params,
        pubsubTopic
      };
    },

    filter: {
      async subscribe(decoder, receive) {
        calls.push('subscribe');
        callback = receive;
        return subscribeResult;
      },

      unsubscribeAll() {
        calls.push('unsubscribe');
      }
    },

    lightPush: {
      async send(encoder, message, sendOptions) {
        pushes.push({
          encoder,
          message,
          options: sendOptions
        });

        return pushResult;
      }
    }
  };

  const backend = createWakuBackend(async () => {
    loads++;

    return {
      WakuEvent: {
        Connection: 'waku:connection'
      },

      Protocols: {
        LightPush: 'lightpush',
        Filter: 'filter'
      },

      async createLightNode(params) {
        options = params;
        calls.push('create');
        return node;
      }
    };
  }, experiment);

  const controller = new AbortController();

  return {
    backend,
    node,
    calls,
    pushes,
    received,
    controller,
    options: () => options,
    loads: () => loads,

    open: () => backend.open(
      controller.signal,
      payload => received.push(payload),
      () => calls.push('connection-lost')
    ),

    deliver(payload, overrides = {}) {
      callback({
        payload,
        contentTopic: TAVERN_CONTENT_TOPIC,
        pubsubTopic,
        ephemeral: true,
        ...overrides
      });
    },

    setConnected(value) {
      connected = value;
    },

    disconnect() {
      connected = false;

      node.events.dispatchEvent(
        new CustomEvent('waku:connection', {
          detail: false
        })
      );
    },

    setSubscribeResult(value) {
      subscribeResult = value;
    },

    setPushResult(value) {
      pushResult = value;
    }
  };
}

test('Waku backend is lazy and uses explicit ephemeral routing', async () => {
  const f = fixture();

  assert.equal(f.loads(), 0);

  const connection = await f.open();

  assert.equal(f.loads(), 1);

  assert.deepEqual(f.options(), {
    autoStart: false,
    defaultBootstrap: true,
    discovery: {
      dns: true,
      peerExchange: true,
      peerCache: false
    },
    networkConfig: {
      clusterId: TAVERN_CLUSTER_ID,
      numShardsInCluster: 8
    }
  });

  assert.deepEqual(f.calls.slice(0, 3), [
    'create',
    'start',
    ['wait', ['lightpush', 'filter'], 15000]
  ]);

  assert.ok(f.calls.some(call =>
    Array.isArray(call) &&
    call[0] === 'encoder' &&
    call[1].ephemeral === true
  ));

  await connection.close();
});

test('Waku backend rejects unrelated and oversized incoming messages', async () => {
  const f = fixture();
  const connection = await f.open();

  f.deliver(Uint8Array.of(1), {
    contentTopic: '/foreign/1/chat/json'
  });

  f.deliver(Uint8Array.of(1), {
    pubsubTopic: '/waku/2/rs/1/7'
  });

  f.deliver(Uint8Array.of(1), {
    ephemeral: false
  });

  f.deliver(new Uint8Array(16385));
  f.deliver(new Uint8Array(0));
  f.deliver('invalid');

  const valid = Uint8Array.of(7, 8);

  f.deliver(valid);
  valid[0] = 99;

  assert.deepEqual(f.received, [
    Uint8Array.of(7, 8)
  ]);

  await connection.close();
});

test('Waku backend disables SDK retries and requires peer acknowledgement', async () => {
  const f = fixture();
  const connection = await f.open();

  const signal = new AbortController().signal;

  assert.equal(
    await connection.send(Uint8Array.of(1), signal),
    'accepted'
  );

  assert.deepEqual(f.pushes[0].options, {
    autoRetry: false,
    maxAttempts: 1
  });

  assert.equal(f.pushes[0].encoder.ephemeral, true);

  f.setPushResult({
    successes: [],
    failures: [{}]
  });

  assert.equal(
    await connection.send(Uint8Array.of(2), signal),
    'unknown'
  );

  assert.equal(f.pushes.length, 2);

  await connection.close();
});

test('Waku backend rejects writes after peer disconnection', async () => {
  const f = fixture();
  const connection = await f.open();

  f.setConnected(false);

  await assert.rejects(connection.send(
    Uint8Array.of(1),
    new AbortController().signal
  ));

  assert.equal(f.pushes.length, 0);

  await connection.close();
});

test('Waku backend cleans up a failed subscription', async () => {
  const f = fixture();

  f.setSubscribeResult(false);

  await assert.rejects(f.open(), /subscription failed/);

  assert.deepEqual(
    f.calls.slice(-2),
    ['unsubscribe', 'stop']
  );
});

test('Waku backend cleans up aborted initialization', async () => {
  const f = fixture();

  f.node.start = async () => {
    f.controller.abort();
  };

  await assert.rejects(f.open());

  assert.equal(f.calls.at(-1), 'stop');

  assert.equal(
    f.calls.includes('subscribe'),
    false
  );
});

test('Waku backend stops after peer discovery failure', async () => {
  const f = fixture();

  f.node.waitForPeers = async () => {
    throw new Error('Synthetic discovery failure');
  };

  await assert.rejects(f.open(), /discovery failure/);

  assert.equal(f.calls.at(-1), 'stop');
});

test('Waku backend close is idempotent and suppresses stale callbacks', async () => {
  const f = fixture();
  const connection = await f.open();

  const first = connection.close();
  const second = connection.close();

  assert.equal(first, second);

  f.deliver(Uint8Array.of(1));

  await first;

  assert.equal(f.received.length, 0);

  assert.equal(
    f.calls.filter(call => call === 'stop').length,
    1
  );

  assert.equal(
    f.calls.filter(call => call === 'unsubscribe').length,
    1
  );
});

test('Waku backend connection outlives its initialization signal', async () => {
  const f = fixture();
  const connection = await f.open();

  f.controller.abort();

  f.deliver(Uint8Array.of(1));

  assert.equal(f.received.length, 1);

  await connection.close();
});

test('Waku backend never dispatches an already cancelled send', async () => {
  const f = fixture();
  const connection = await f.open();

  const controller = new AbortController();
  controller.abort();

  await assert.rejects(connection.send(
    Uint8Array.of(1),
    controller.signal
  ));

  assert.equal(f.pushes.length, 0);

  await connection.close();
});

test('integrated Waku transport sends and receives through adapter',
  async () => {
    const f = fixture();
    const received = [];

    const transport = createTavernTransport(
      f.backend,
      payload => received.push(payload)
    );

    assert.equal(f.loads(), 0);

    await transport.connect();

    assert.equal(transport.getPhase(), 'connected');

    f.deliver(Uint8Array.of(1, 2));

    assert.deepEqual(received, [
      Uint8Array.of(1, 2)
    ]);

    assert.equal(
      await transport.send(Uint8Array.of(3)),
      'accepted'
    );

    assert.equal(f.pushes.length, 1);

    await transport.close();

    assert.equal(transport.getPhase(), 'closed');
  }
);

test('integrated Waku transport fails closed on connection loss',
  async () => {
    const f = fixture();
    const received = [];

    const transport = createTavernTransport(
      f.backend,
      payload => received.push(payload)
    );

    await transport.connect();

    f.disconnect();

    assert.equal(transport.getPhase(), 'failed');

    f.deliver(Uint8Array.of(1));

    assert.equal(received.length, 0);

    await assert.rejects(
      transport.send(Uint8Array.of(2))
    );

    assert.equal(f.pushes.length, 0);

    // A recovered peer does not reactivate an old transport.
    f.setConnected(true);

    f.node.events.dispatchEvent(
      new CustomEvent('waku:connection', {
        detail: true
      })
    );

    assert.equal(transport.getPhase(), 'failed');

    await assert.rejects(transport.connect());

    await transport.close();

    assert.equal(
      f.calls.filter(call => call === 'stop').length,
      1
    );
  }
);

test('integrated Waku transport cancels pending send on disconnect',
  async () => {
    const f = fixture();

    let resolvePush;
    let dispatched;

    const started = new Promise(resolve => {
      dispatched = resolve;
    });

    f.node.lightPush.send = async () => {
      dispatched();

      return new Promise(resolve => {
        resolvePush = resolve;
      });
    };

    const transport = createTavernTransport(
      f.backend,
      () => {}
    );

    await transport.connect();

    const pending = transport.send(Uint8Array.of(1));

    await started;

    f.disconnect();

    assert.equal(await pending, 'unknown');
    assert.equal(transport.getPhase(), 'failed');

    resolvePush({
      successes: [{}],
      failures: []
    });

    await transport.close();

    assert.equal(transport.getPhase(), 'closed');
  }
);

test('Waku backend rejects lost connectivity during subscription',
  async () => {
    const f = fixture();

    f.node.filter.subscribe = async () => {
      f.setConnected(false);
      return true;
    };

    await assert.rejects(
      f.open(),
      /disconnected during initialization/
    );

    assert.equal(f.calls.at(-1), 'stop');
  }
);

test('Waku backend detects silent connectivity loss before sending',
  async () => {
    const f = fixture();

    const transport = createTavernTransport(
      f.backend,
      () => {}
    );

    await transport.connect();

    f.setConnected(false);

    assert.equal(
      await transport.send(Uint8Array.of(1)),
      'unknown'
    );

    assert.equal(transport.getPhase(), 'failed');
    assert.equal(f.pushes.length, 0);

    await transport.close();
  }
);

test('Waku backend ignores connection events after explicit close',
  async () => {
    const f = fixture();

    const connection = await f.open();

    await connection.close();

    f.disconnect();

    assert.equal(
      f.calls.includes('connection-lost'),
      false
    );

    assert.equal(
      f.calls.filter(call => call === 'stop').length,
      1
    );
  }
);


// Experimental Logos lifecycle regressions

function experimentalFixture() {
  let connected = true;
  const stages = [];

  const experiment = {
    config: {
      address: '/dns4/localhost/tcp/18000/wss/p2p/test',
      clusterId: 42,
      shardCount: 8
    },
    muxer: { streamMuxers: [] },

    async dial(node, address) {
      stages.push('dial');
      assert.equal(address, experiment.config.address);
    },

    async ready(node, signal) {
      signal.throwIfAborted();
      stages.push('ready');
    },

    connected() {
      return connected;
    }
  };

  return {
    ...fixture(experiment),
    stages,
    experiment,
    loseOriginal() {
      connected = false;
    }
  };
}

test('Logos experiment disables public discovery', async () => {
  const h = experimentalFixture();
  const connection = await h.open();

  try {
    const options = h.options();

    assert.equal(options.defaultBootstrap, false);
    assert.deepEqual(options.discovery, {
      dns: false,
      peerExchange: false,
      peerCache: false
    });

    assert.equal(options.networkConfig.clusterId, 42);
    assert.equal(options.networkConfig.numShardsInCluster, 8);
    assert.equal(options.libp2p, h.experiment.muxer);
    assert.deepEqual(h.stages, ['dial', 'ready']);
  } finally {
    await connection.close();
  }
});

test('Logos rejects replacement connection before submission', async () => {
  const h = experimentalFixture();
  const connection = await h.open();

  try {
    h.loseOriginal();

    await assert.rejects(() =>
      connection.send(
        new Uint8Array([1]),
        h.controller.signal
      )
    );

    assert.equal(h.pushes.length, 0);
    assert.ok(h.calls.includes('connection-lost'));
  } finally {
    await connection.close();
  }
});

test('Logos rejects acknowledgement after original connection loss', async () => {
  const h = experimentalFixture();
  const connection = await h.open();

  h.node.lightPush.send = async () => {
    h.loseOriginal();
    return { successes: [{}], failures: [] };
  };

  try {
    assert.equal(
      await connection.send(
        new Uint8Array([1]),
        h.controller.signal
      ),
      'unknown'
    );

    assert.ok(h.calls.includes('connection-lost'));
  } finally {
    await connection.close();
  }
});

test('Stalled SDK shutdown fails closed within deadline', {
  timeout: 8000
}, async () => {
  const h = fixture();
  const connection = await h.open();

  let stops = 0;

  h.node.stop = () => {
    stops++;
    return new Promise(() => {});
  };

  const started = performance.now();
  const closing = connection.close();

  assert.equal(connection.close(), closing);

  await assert.rejects(closing, {
    name: 'TavernCleanupError'
  });

  assert.ok(performance.now() - started < 7000);
  assert.equal(stops, 1);

  await assert.rejects(() =>
    connection.send(
      new Uint8Array([1]),
      h.controller.signal
    )
  );
});
