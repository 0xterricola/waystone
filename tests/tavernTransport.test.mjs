import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  entryPoints: ['src/tavern/transport.ts'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
  logLevel: 'silent'
});

const {
  createTavernTransport,
  MAX_TAVERN_PAYLOAD
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text).toString('base64')
);

function deferred() {
  let resolve, reject;

  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });

  return { promise, resolve, reject };
}

function fixture(overrides = {}) {
  const received = [];
  const sent = [];

  let deliver;
  let opens = 0;
  let closes = 0;

  const connection = {
    async send(payload, signal) {
      signal.throwIfAborted();
      sent.push(payload);
      return 'accepted';
    },
    async close() {
      closes++;
    },
    ...overrides
  };

  const transport = createTavernTransport({
    async open(signal, callback) {
      signal.throwIfAborted();
      opens++;
      deliver = callback;
      return connection;
    }
  }, payload => received.push(payload));

  return {
    transport,
    received,
    sent,
    deliver: payload => deliver(payload),
    opens: () => opens,
    closes: () => closes
  };
}

test('Tavern transport remains inactive until explicit connect',
  async () => {
    const f = fixture();

    assert.equal(f.transport.getPhase(), 'idle');
    assert.equal(f.opens(), 0);

    await assert.rejects(
      f.transport.send(Uint8Array.of(1))
    );

    await f.transport.connect();

    assert.equal(f.transport.getPhase(), 'connected');
    assert.equal(f.opens(), 1);

    await assert.rejects(f.transport.connect());

    await f.transport.close();
  }
);

test('Tavern transport bounds and snapshots incoming payloads',
  async () => {
    const f = fixture();
    await f.transport.connect();

    f.deliver(new Uint8Array(0));
    f.deliver(new Uint8Array(MAX_TAVERN_PAYLOAD + 1));
    f.deliver('invalid');

    const original = Uint8Array.of(7, 8);
    f.deliver(original);
    original[0] = 99;

    assert.equal(f.received.length, 1);
    assert.deepEqual(f.received[0], Uint8Array.of(7, 8));

    await f.transport.close();
  }
);

test('Tavern transport snapshots outgoing payloads',
  async () => {
    const f = fixture();
    await f.transport.connect();

    const original = Uint8Array.of(1, 2, 3);
    const result = f.transport.send(original);

    original[0] = 99;

    assert.equal(await result, 'accepted');
    assert.deepEqual(f.sent[0], Uint8Array.of(1, 2, 3));

    await assert.rejects(
      f.transport.send(new Uint8Array(MAX_TAVERN_PAYLOAD + 1))
    );

    await f.transport.close();
  }
);

test('Tavern transport rejects concurrent sends',
  async () => {
    const waiting = deferred();
    const f = fixture({
      send: () => waiting.promise
    });

    await f.transport.connect();

    const first = f.transport.send(Uint8Array.of(1));

    await assert.rejects(
      f.transport.send(Uint8Array.of(2))
    );

    waiting.resolve('accepted');

    assert.equal(await first, 'accepted');

    await f.transport.close();
  }
);

test('Tavern transport does not retry uncertain submissions',
  async () => {
    let attempts = 0;

    const f = fixture({
      async send() {
        attempts++;
        throw new Error('Synthetic transport failure');
      }
    });

    await f.transport.connect();

    assert.equal(
      await f.transport.send(Uint8Array.of(1)),
      'unknown'
    );

    assert.equal(attempts, 1);

    await f.transport.close();
  }
);

test('Tavern transport closes exactly once and ignores stale input',
  async () => {
    const f = fixture();

    await f.transport.connect();

    const first = f.transport.close();
    const second = f.transport.close();

    assert.equal(first, second);

    await first;

    f.deliver(Uint8Array.of(1));

    assert.equal(f.transport.getPhase(), 'closed');
    assert.equal(f.received.length, 0);
    assert.equal(f.closes(), 1);

    await assert.rejects(f.transport.connect());
    await assert.rejects(
      f.transport.send(Uint8Array.of(1))
    );
  }
);

test('Tavern transport disposes resources from a late connection',
  async () => {
    const waiting = deferred();

    let closes = 0;
    let observedSignal;

    const transport = createTavernTransport({
      open(signal) {
        observedSignal = signal;
        return waiting.promise;
      }
    }, () => assert.fail('Unexpected message'));

    const connecting = transport.connect();
    const rejected = assert.rejects(connecting);

    await Promise.resolve();

    const closing = transport.close();

    await rejected;

    assert.equal(observedSignal.aborted, true);

    waiting.resolve({
      async send() {
        assert.fail('Unexpected send');
      },
      async close() {
        closes++;
      }
    });

    await closing;

    assert.equal(closes, 1);
    assert.equal(transport.getPhase(), 'closed');
  }
);

test('Tavern transport invalidates in-flight send on close',
  async () => {
    const waiting = deferred();

    const f = fixture({
      send: () => waiting.promise
    });

    await f.transport.connect();

    const sending = f.transport.send(Uint8Array.of(1));

    await Promise.resolve();
    await f.transport.close();

    assert.equal(await sending, 'unknown');

    waiting.resolve('accepted');

    assert.equal(f.transport.getPhase(), 'closed');
    assert.equal(f.closes(), 1);
  }
);

test('Tavern transport exposes connection failure',
  async () => {
    const transport = createTavernTransport({
      async open() {
        throw new Error('Synthetic discovery failure');
      }
    }, () => {});

    await assert.rejects(transport.connect());

    assert.equal(transport.getPhase(), 'failed');

    await transport.close();

    assert.equal(transport.getPhase(), 'closed');
  }
);
