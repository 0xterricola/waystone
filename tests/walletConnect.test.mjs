import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import ts from 'typescript';

function compile(source) {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext
    }
  });

  return 'data:text/javascript;base64,' +
    Buffer.from(outputText).toString('base64');
}

function read(name) {
  return readFileSync(
    new URL(`../src/auth/${name}.ts`, import.meta.url),
    'utf8'
  );
}

const storageUrl = compile(read('ephemeralStorage'));
const abortableUrl = compile(read('abortable'));
const configUrl = compile(read('walletConnectConfig'));

const sdkUrl = compile(`
  export const UniversalProvider = {
    init: options => globalThis.__wcTestInit(options)
  };
`);

const authUrl = compile(`
  export async function signInHypersnap(
    wallet, audience, signal
  ) {
    const accounts = await wallet.request({
      method: 'eth_requestAccounts'
    });

    await wallet.request({
      method: 'personal_sign',
      params: ['0x1234', accounts[0]]
    });

    signal.throwIfAborted();

    return { identity: { fid: '42' } };
  }
`);

const reactionWalletUrl = compile(`
  export async function approveReactionKey(
    wallet, input, signal
  ) {
    const accounts = await wallet.request({
      method: 'eth_requestAccounts'
    });

    if (accounts[0].toLowerCase() !==
        input.custody.toLowerCase()) {
      throw new Error('Custody mismatch');
    }

    for (const primaryType of [
      'SignedKeyRequest', 'KeyAdd'
    ]) {
      await wallet.request({
        method: 'eth_signTypedData_v4',
        params: [
          accounts[0],
          JSON.stringify({ primaryType })
        ]
      });
    }

    signal.throwIfAborted();

    return { nonce: input.currentUserNonce + 1 };
  }
`);

const source = read('walletConnect')
  .replace(
    "'./reactionWallet'",
    JSON.stringify(reactionWalletUrl)
  )
  .replace("'./ephemeralStorage'", JSON.stringify(storageUrl))
  .replace("'./abortable'", JSON.stringify(abortableUrl))
  .replace("'./walletConnectConfig'", JSON.stringify(configUrl))
  .replace("'./hypersnap'", JSON.stringify(authUrl))
  .replace(
    "'@walletconnect/universal-provider'",
    JSON.stringify(sdkUrl)
  );

const {
  signInWithWalletConnect,
  approveReactionKeyWithWalletConnect
} =
  await import(compile(source));

const ADDRESS = '0x' + '1'.repeat(40);
const AUDIENCE = 'https://example.com/waystone/';

function deferred() {
  let resolve;
  let reject;

  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });

  return { promise, resolve, reject };
}

function approvedSession(method = 'personal_sign') {
  return {
    topic: 'mock-session',
    namespaces: {
      eip155: {
        chains: ['eip155:1'],
        methods: [method],
        events: [],
        accounts: [`eip155:1:${ADDRESS}`]
      }
    }
  };
}

function mockProvider({
  disconnectFails = false,
  method = 'personal_sign'
} = {}) {
  const events = new EventEmitter();
  const pairing = deferred();
  const started = deferred();

  const calls = {
    disconnect: 0,
    cleanup: 0,
    heartbeatStop: 0,
    transportClose: 0,
    requests: []
  };

  const provider = {
    session: undefined,

    on: events.on.bind(events),
    removeListener: events.removeListener.bind(events),

    client: {
      core: {
        heartbeat: {
          stop() {
            calls.heartbeatStop++;
          }
        },
        relayer: {
          async transportClose() {
            calls.transportClose++;
          }
        }
      }
    },

    async connect(options) {
      assert.deepEqual(options.namespaces, {
        eip155: {
          chains: ['eip155:1'],
          methods: [method],
          events: []
        }
      });

      started.resolve();

      events.emit('display_uri', 'wc:mock');

      const session = await pairing.promise;

      provider.session = session;

      await provider.storage.setItem('session', session);

      return session;
    },

    async request(args, chain) {
      calls.requests.push({ args, chain });
      return 'mock-signature';
    },

    async disconnect() {
      calls.disconnect++;

      if (disconnectFails) {
        throw new Error('relay unavailable');
      }

      provider.session = undefined;
      await provider.storage.removeItem('session');
    },

    async cleanupPendingPairings() {
      calls.cleanup++;
    }
  };

  return { provider, pairing, started, calls, events };
}

function install(...mocks) {
  const options = [];

  globalThis.__wcTestInit = async config => {
    const mock = mocks.shift();

    assert.ok(mock, 'unexpected provider initialization');

    options.push(config);
    mock.provider.storage = config.storage;

    return mock.provider;
  };

  return options;
}

function begin(controller = new AbortController(), onUri = () => {}) {
  return signInWithWalletConnect(
    AUDIENCE,
    controller.signal,
    onUri
  );
}

const tick = () =>
  new Promise(resolve => setImmediate(resolve));

test('successful login signs only on mainnet and cleans up',
  { timeout: 2000 }, async () => {
    const mock = mockProvider();
    const options = install(mock);
    const uris = [];

    const result = begin(
      new AbortController(),
      uri => uris.push(uri)
    );

    await mock.started.promise;
    mock.pairing.resolve(approvedSession());

    assert.equal((await result).identity.fid, '42');
    assert.deepEqual(uris, ['wc:mock']);
    assert.equal(mock.calls.disconnect, 1);
    assert.equal(mock.calls.heartbeatStop, 1);
    assert.equal(mock.calls.transportClose, 1);
    assert.deepEqual(
      await mock.provider.storage.getKeys(), []
    );
    assert.equal(mock.events.listenerCount('display_uri'), 0);
    assert.equal(options[0].telemetryEnabled, false);

    assert.deepEqual(mock.calls.requests, [{
      args: {
        method: 'personal_sign',
        params: ['0x1234', ADDRESS]
      },
      chain: 'eip155:1'
    }]);
});

test('cancel pending pairing and retry independently',
  { timeout: 2000 }, async () => {
    const a = mockProvider();
    const b = mockProvider();
    const options = install(a, b);

    const controller = new AbortController();
    const first = begin(controller);

    await a.started.promise;

    controller.abort();

    await assert.rejects(first, { name: 'AbortError' });

    assert.equal(a.calls.heartbeatStop, 1);
    assert.equal(a.calls.transportClose, 1);

    const second = begin();

    await b.started.promise;

    assert.notEqual(
      options[0].customStoragePrefix,
      options[1].customStoragePrefix
    );
    assert.notEqual(
      options[0].storage,
      options[1].storage
    );

    b.pairing.resolve(approvedSession());

    assert.equal((await second).identity.fid, '42');

    a.pairing.resolve(approvedSession());

    await tick();
    await tick();

    assert.equal(a.calls.disconnect, 1);
    assert.equal(a.calls.requests.length, 0);
    assert.deepEqual(await a.provider.storage.getKeys(), []);
    assert.deepEqual(await b.provider.storage.getKeys(), []);
});

test('disconnect failure prevents identity activation',
  { timeout: 2000 }, async () => {
    const mock = mockProvider({ disconnectFails: true });

    install(mock);

    const result = begin();

    await mock.started.promise;
    mock.pairing.resolve(approvedSession());

    await assert.rejects(
      result,
      /Wallet connection cleanup failed/
    );

    assert.deepEqual(
      await mock.provider.storage.getKeys(), []
    );

    await mock.provider.storage.setItem(
      'late-session',
      'forbidden'
    );

    assert.deepEqual(
      await mock.provider.storage.getKeys(), []
    );

    assert.equal(mock.calls.heartbeatStop, 1);
    assert.equal(mock.calls.transportClose, 1);
});

test('reject surplus permissions before requesting signatures',
  { timeout: 2000 }, async () => {
    const variants = [
      session => session.namespaces.eip155.methods.push(
        'eth_sendTransaction'
      ),
      session => session.namespaces.eip155.events.push(
        'accountsChanged'
      ),
      session => session.namespaces.eip155.chains.push(
        'eip155:10'
      ),
      session => session.namespaces.eip155.accounts.push(
        `eip155:10:${ADDRESS}`
      ),
      session => {
        session.namespaces.other = {};
      }
    ];

    for (const mutate of variants) {
      const mock = mockProvider();

      install(mock);

      const result = begin();

      await mock.started.promise;

      const session = approvedSession();
      mutate(session);

      mock.pairing.resolve(session);

      await assert.rejects(
        result,
        /Unexpected wallet permissions/
      );

      assert.equal(mock.calls.requests.length, 0);
      assert.equal(mock.calls.disconnect, 1);
      assert.deepEqual(
        await mock.provider.storage.getKeys(), []
      );
    }
});

test('late initialization after cancellation is disposed',
  { timeout: 2000 }, async () => {
    const mock = mockProvider();
    const initialization = deferred();
    const started = deferred();

    globalThis.__wcTestInit = async options => {
      mock.provider.storage = options.storage;
      started.resolve();

      await initialization.promise;

      return mock.provider;
    };

    const controller = new AbortController();
    const result = begin(controller);

    await started.promise;

    controller.abort();

    await assert.rejects(result, { name: 'AbortError' });

    initialization.resolve();

    await tick();
    await tick();

    assert.equal(mock.calls.heartbeatStop, 1);
    assert.equal(mock.calls.transportClose, 1);
    assert.deepEqual(
      await mock.provider.storage.getKeys(), []
    );
});

const reactionInput = {
  fid: '42',
  custody: ADDRESS,
  publicKey: '0x' + 'ab'.repeat(32),
  currentUserNonce: 7,
  timestamp: 100
};

const TYPED = 'eth_signTypedData_v4';

function beginApproval(
  controller = new AbortController(),
  onUri = () => {}
) {
  return approveReactionKeyWithWalletConnect(
    reactionInput,
    controller.signal,
    onUri
  );
}

test('publishing requests only typed-data signatures',
  { timeout: 2000 }, async () => {
    const mock = mockProvider({ method: TYPED });
    install(mock);

    const result = beginApproval();

    await mock.started.promise;
    mock.pairing.resolve(approvedSession(TYPED));

    assert.equal((await result).nonce, 8);

    assert.equal(mock.calls.requests.length, 2);

    for (const request of mock.calls.requests) {
      assert.equal(request.args.method, TYPED);
      assert.equal(request.args.params[0], ADDRESS);
      assert.equal(request.chain, 'eip155:1');
    }

    assert.equal(mock.calls.disconnect, 1);
    assert.equal(mock.calls.heartbeatStop, 1);
    assert.equal(mock.calls.transportClose, 1);
    assert.deepEqual(
      await mock.provider.storage.getKeys(), []
    );
});

test('publishing rejects surplus wallet permissions',
  { timeout: 2000 }, async () => {
    for (const extra of [
      'personal_sign',
      'eth_sendTransaction',
      'eth_sign'
    ]) {
      const mock = mockProvider({ method: TYPED });
      install(mock);

      const result = beginApproval();

      await mock.started.promise;

      const session = approvedSession(TYPED);
      session.namespaces.eip155.methods.push(extra);

      mock.pairing.resolve(session);

      await assert.rejects(
        result, /Unexpected wallet permissions/
      );

      assert.equal(mock.calls.requests.length, 0);
      assert.equal(mock.calls.disconnect, 1);
    }
});

test('identity and publishing share one pairing lock',
  { timeout: 2000 }, async () => {
    const mock = mockProvider();
    install(mock);

    const controller = new AbortController();
    const login = begin(controller);

    await mock.started.promise;

    await assert.rejects(
      beginApproval(),
      /Wallet pairing already active/
    );

    controller.abort();

    await assert.rejects(login, { name: 'AbortError' });

    mock.pairing.resolve(approvedSession());
    await tick();
    await tick();
});

test('publishing cleanup failure prevents approval return',
  { timeout: 2000 }, async () => {
    const mock = mockProvider({
      method: TYPED,
      disconnectFails: true
    });

    install(mock);

    const result = beginApproval();

    await mock.started.promise;
    mock.pairing.resolve(approvedSession(TYPED));

    await assert.rejects(
      result, /Wallet connection cleanup failed/
    );

    assert.deepEqual(
      await mock.provider.storage.getKeys(), []
    );
});

test('cancelled publishing pairing never signs',
  { timeout: 2000 }, async () => {
    const mock = mockProvider({ method: TYPED });
    install(mock);

    const controller = new AbortController();
    const result = beginApproval(controller);

    await mock.started.promise;
    controller.abort();

    await assert.rejects(
      result, { name: 'AbortError' }
    );

    mock.pairing.resolve(approvedSession(TYPED));

    await tick();
    await tick();

    assert.equal(mock.calls.requests.length, 0);
    assert.equal(mock.calls.disconnect, 1);
    assert.deepEqual(
      await mock.provider.storage.getKeys(), []
    );
});
