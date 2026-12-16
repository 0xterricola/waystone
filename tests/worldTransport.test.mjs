import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/world/transport.ts';
      export * from './src/world/protocol.ts';
      export * from './src/tavern/wakuBackend.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  bundle: true,
  define: {
    'import.meta.env.DEV': 'true'
  },
  platform: 'browser',
  format: 'esm',
  write: false,
  logLevel: 'silent'
});

const {
  createWorldTransport,
  createWakuBackend,
  WORLD_CONTENT_TOPIC,
  TAVERN_CONTENT_TOPIC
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

function fixture(behavior = {}) {
  const controller = new AbortController();

  const received = [];
  const sent = [];

  let incoming;
  let lost;
  let closes = 0;

  const transport = createWorldTransport({
    async open(signal, receive, onLost) {
      incoming = receive;
      lost = onLost;

      await behavior.open?.(signal);

      return {
        async send(payload, signal) {
          sent.push(new Uint8Array(payload));

          return await behavior.send?.(
            payload, signal
          ) ?? 'accepted';
        },

        async close() {
          closes++;

          await behavior.close?.();
        }
      };
    }
  });

  return {
    transport,
    controller,
    received,
    sent,

    connect(onConnectionLost) {
      return transport.connect(
        bytes => received.push(bytes),
        controller.signal,
        onConnectionLost
      );
    },

    receive(bytes) {
      incoming(bytes);
    },

    disconnect() {
      lost();
    },

    closes: () => closes
  };
}

test('World transport connects and exchanges bounded payloads',
  async () => {
    const f = fixture();

    try {
      await f.connect();

      f.receive(new Uint8Array([1, 2, 3]));

      assert.equal(
        f.received.length,
        1
      );

      assert.equal(
        await f.transport.send(
          new Uint8Array([4, 5, 6]),
          f.controller.signal
        ),
        'accepted'
      );

      assert.equal(f.sent.length, 1);
    } finally {
      await f.transport.close();
    }

    assert.equal(f.closes(), 1);
  }
);

test('World transport does not forward malformed incoming payloads',
  async () => {
    const f = fixture();

    try {
      await f.connect();

      f.receive(new Uint8Array());
      f.receive(new Uint8Array(16385));

      assert.equal(f.received.length, 0);
    } finally {
      await f.transport.close();
    }
  }
);

test('World transport snapshots mutable received payloads',
  async () => {
    const f = fixture();

    try {
      await f.connect();

      const bytes = new Uint8Array([1, 2, 3]);

      f.receive(bytes);

      bytes.fill(0);

      assert.deepEqual(
        f.received[0],
        new Uint8Array([1, 2, 3])
      );
    } finally {
      await f.transport.close();
    }
  }
);

test('World transport preserves ambiguous submission outcomes',
  async () => {
    const f = fixture({
      send: async () => 'unknown'
    });

    try {
      await f.connect();

      assert.equal(
        await f.transport.send(
          new Uint8Array([1]),
          f.controller.signal
        ),
        'unknown'
      );

      assert.equal(f.sent.length, 1);
    } finally {
      await f.transport.close();
    }
  }
);

test('World transport cancellation closes connection exactly once',
  async () => {
    const f = fixture();

    await f.connect();

    f.controller.abort();

    await f.transport.close();
    await f.transport.close();

    assert.equal(f.closes(), 1);

    f.receive(new Uint8Array([1]));

    assert.equal(f.received.length, 0);

    await assert.rejects(() =>
      f.transport.send(
        new Uint8Array([1]),
        new AbortController().signal
      )
    );
  }
);

test('World transport connection loss prevents further submissions',
  async () => {
    const f = fixture();

    await f.connect();

    f.disconnect();

    await assert.rejects(() =>
      f.transport.send(
        new Uint8Array([1]),
        f.controller.signal
      )
    );

    await f.transport.close();

    assert.equal(f.closes(), 1);
  }
);

test('World transport never reconnects a used session',
  async () => {
    const f = fixture();

    await f.connect();

    await assert.rejects(() => f.connect());

    await f.transport.close();

    await assert.rejects(() => f.connect());

    assert.equal(f.closes(), 1);
  }
);

test('Cancelled connection releases late startup resource',
  async () => {
    const gate = deferred();
    const entered = deferred();

    const f = fixture({
      async open() {
        entered.resolve();

        await gate.promise;
      }
    });

    const pending = f.connect();

    const rejected = assert.rejects(pending);

    await entered.promise;

    f.controller.abort();

    gate.resolve();

    await rejected;
    await f.transport.close();

    assert.equal(f.closes(), 1);
  }
);

test('Cleanup errors remain visible to connection owner',
  async () => {
    const f = fixture({
      close: async () => {
        throw new Error('Synthetic cleanup failure');
      }
    });

    await f.connect();

    await assert.rejects(() =>
      f.transport.close(),
      /Synthetic cleanup failure/
    );

    await assert.rejects(() =>
      f.transport.close(),
      /Synthetic cleanup failure/
    );

    assert.equal(f.closes(), 1);
  }
);

test('Shared backend rejects arbitrary content topics', () => {
  for (const topic of [
    '',
    '/foreign/1/world/json',
    '/waystone/2/world/json'
  ]) {
    assert.throws(() =>
      createWakuBackend(
        undefined,
        undefined,
        topic
      )
    );
  }

  assert.notEqual(
    WORLD_CONTENT_TOPIC,
    TAVERN_CONTENT_TOPIC
  );
});

function mockSdk() {
  const routes = {};
  let subscription;

  const pubsubTopic =
    '/waku/2/rs/42/0';

  const node = {
    async start() {},
    async stop() {},
    async waitForPeers() {},

    isStarted: () => true,
    isConnected: () => true,

    events: {
      addEventListener() {},
      removeEventListener() {}
    },

    createEncoder(options) {
      routes.encoder = options;

      return {
        ...options,
        pubsubTopic
      };
    },

    createDecoder(options) {
      routes.decoder = options;

      return {
        ...options,
        pubsubTopic
      };
    },

    filter: {
      async subscribe(decoder, receive) {
        subscription = receive;

        return true;
      },

      unsubscribeAll() {}
    },

    lightPush: {
      async send(encoder, message, options) {
        routes.submitted = encoder.contentTopic;
        routes.sendOptions = options;

        return {successes: [{}]};
      }
    }
  };

  const sdk = {
    async createLightNode() {
      return node;
    },

    Protocols: {
      LightPush: 'lightpush',
      Filter: 'filter'
    },

    WakuEvent: {
      Connection: 'connection'
    }
  };

  return {
    sdk,
    routes,

    receive(contentTopic, overrides = {}) {
      subscription({
        contentTopic,
        pubsubTopic,
        ephemeral: true,
        payload: new Uint8Array([1]),
        ...overrides
      });
    }
  };
}

test('World backend isolates encoder decoder and incoming topic',
  async () => {
    const f = mockSdk();

    const transport = createWorldTransport(
      createWakuBackend(
        async () => f.sdk,
        {
          config: {
            endpoint: '/dns4/localhost/tcp/18000/wss'
          },
          muxer: {},
          async dial() {},
          async ready() {},
          connected: () => true
        },
        WORLD_CONTENT_TOPIC
      )
    );

    const controller = new AbortController();
    const received = [];

    try {
      await transport.connect(
        bytes => received.push(bytes),
        controller.signal
      );

      assert.equal(
        f.routes.encoder.contentTopic,
        WORLD_CONTENT_TOPIC
      );

      assert.equal(
        f.routes.decoder.contentTopic,
        WORLD_CONTENT_TOPIC
      );

      assert.equal(
        f.routes.encoder.ephemeral,
        true
      );

      f.receive(TAVERN_CONTENT_TOPIC);
      f.receive(WORLD_CONTENT_TOPIC, {
        ephemeral: false
      });
      f.receive(WORLD_CONTENT_TOPIC, {
        pubsubTopic: 'foreign'
      });

      assert.equal(received.length, 0);

      f.receive(WORLD_CONTENT_TOPIC);

      assert.equal(received.length, 1);

      assert.equal(
        await transport.send(
          new Uint8Array([1]),
          controller.signal
        ),
        'accepted'
      );

      assert.equal(
        f.routes.submitted,
        WORLD_CONTENT_TOPIC
      );

      assert.equal(
        f.routes.sendOptions.autoRetry,
        false
      );

      assert.equal(
        f.routes.sendOptions.maxAttempts,
        1
      );
    } finally {
      await transport.close();
    }
  }
);

test('Existing Tavern backend retains default topic isolation',
  async () => {
    const f = mockSdk();

    const backend = createWakuBackend(
      async () => f.sdk
    );

    const received = [];

    const connection = await backend.open(
      new AbortController().signal,
      bytes => received.push(bytes),
      () => {}
    );

    try {
      assert.equal(
        f.routes.encoder.contentTopic,
        TAVERN_CONTENT_TOPIC
      );

      assert.equal(
        f.routes.decoder.contentTopic,
        TAVERN_CONTENT_TOPIC
      );

      f.receive(WORLD_CONTENT_TOPIC);

      assert.equal(received.length, 0);

      f.receive(TAVERN_CONTENT_TOPIC);

      assert.equal(received.length, 1);
    } finally {
      await connection.close();
    }
  }
);

test('Transport connection loss is propagated exactly once',
  async () => {
    const f = fixture();

    let notifications = 0;

    await f.connect(() => {
      notifications++;
    });

    f.disconnect();
    f.disconnect();

    assert.equal(notifications, 1);

    f.receive(new Uint8Array([1]));

    assert.equal(f.received.length, 0);

    await f.transport.close();

    assert.equal(f.closes(), 1);
  }
);

test('Successful send preserves connection cancellation listener',
  async () => {
    const f = fixture();

    await f.connect();

    assert.equal(
      await f.transport.send(
        new Uint8Array([1]),
        f.controller.signal
      ),
      'accepted'
    );

    f.controller.abort();

    // Permit the abort-triggered resource cleanup to run.
    await new Promise(resolve =>
      setTimeout(resolve, 0)
    );

    assert.equal(f.closes(), 1);

    await f.transport.close();

    assert.equal(f.closes(), 1);
  }
);


test('World topic requires explicit experimental transport',
  () => {
    assert.throws(
      () => createWakuBackend(
        undefined,
        undefined,
        WORLD_CONTENT_TOPIC
      ),
      /Unsupported Waystone content topic/
    );
  }
);
