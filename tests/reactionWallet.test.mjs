import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import {
  generatePrivateKey,
  privateKeyToAccount
} from 'viem/accounts';

function moduleUrl(path, imports = {}) {
  const source = readFileSync(
    new URL(path, import.meta.url), 'utf8'
  );

  let { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext
    }
  });

  for (const [name, url] of Object.entries(imports)) {
    outputText = outputText.replaceAll(
      "'" + name + "'",
      JSON.stringify(url)
    ).replaceAll(
      '"' + name + '"',
      JSON.stringify(url)
    );
  }

  return 'data:text/javascript;base64,' +
    Buffer.from(outputText).toString('base64');
}

const authorization = moduleUrl(
  '../src/auth/reactionAuthorization.ts',
  { viem: import.meta.resolve('viem') }
);

const abortable = moduleUrl('../src/auth/abortable.ts');

const { approveReactionKey } = await import(
  moduleUrl('../src/auth/reactionWallet.ts', {
    './reactionAuthorization': authorization,
    './abortable': abortable
  })
);

const owner = privateKeyToAccount(generatePrivateKey());
const other = privateKeyToAccount(generatePrivateKey());

function input(changes = {}) {
  return {
    fid: '21024',
    publicKey: '0x' + 'ab'.repeat(32),
    custody: owner.address,
    currentUserNonce: 7,
    timestamp: Math.floor(Date.now() / 1000) - 1609459200,
    ...changes
  };
}

const signal = () => new AbortController().signal;

function wallet(signer = owner) {
  const calls = [];

  return {
    calls,
    async request(args) {
      calls.push(args);

      if (args.method === 'eth_requestAccounts') {
        return [owner.address];
      }

      assert.equal(args.method, 'eth_signTypedData_v4');
      assert.equal(args.params.length, 2);
      assert.equal(
        args.params[0],
        owner.address.toLowerCase()
      );

      return signer.signTypedData(
        JSON.parse(args.params[1])
      );
    }
  };
}

test('wallet approves exact protocol payloads', async () => {
  const provider = wallet();

  const result = await approveReactionKey(
    provider, input(), signal()
  );

  assert.equal(result.nonce, 8);
  assert.match(result.metadata, /^0x[0-9a-f]+$/);
  assert.equal(result.metadata.length, 578);

  assert.deepEqual(
    provider.calls.map(call => call.method),
    [
      'eth_requestAccounts',
      'eth_signTypedData_v4',
      'eth_signTypedData_v4'
    ]
  );

  const request = JSON.parse(provider.calls[1].params[1]);
  const add = JSON.parse(provider.calls[2].params[1]);

  assert.equal(request.primaryType, 'SignedKeyRequest');
  assert.equal(add.primaryType, 'KeyAdd');
  assert.deepEqual(add.message.scopes, [1, 2, 3, 4, 5, 6]);
  assert.equal(add.message.ttl, 3600);
  assert.equal(add.message.fid, '21024');
  assert.equal(add.domain.chainId, 1);
  assert.equal(add.types.EIP712Domain.length, 3);
});

test('foreign connected wallet cannot authorize', async () => {
  let calls = 0;

  const provider = {
    async request() {
      calls++;
      return [other.address];
    }
  };

  await assert.rejects(
    approveReactionKey(provider, input(), signal()),
    /custody mismatch/
  );

  assert.equal(calls, 1);
});

test('foreign signatures cannot authorize', async () => {
  await assert.rejects(
    approveReactionKey(wallet(other), input(), signal()),
    /custody mismatch/
  );
});

test('wallet rejection stops authorization', async () => {
  const calls = [];

  const provider = {
    async request({ method }) {
      calls.push(method);

      if (method === 'eth_requestAccounts') {
        return [owner.address];
      }

      throw new Error('User rejected');
    }
  };

  await assert.rejects(
    approveReactionKey(provider, input(), signal()),
    /User rejected/
  );

  assert.equal(calls.length, 2);
});

test('malformed signature prevents second approval', async () => {
  let calls = 0;

  const provider = {
    async request({ method }) {
      calls++;

      return method === 'eth_requestAccounts'
        ? [owner.address]
        : '0x1234';
    }
  };

  await assert.rejects(
    approveReactionKey(provider, input(), signal()),
    /Invalid wallet signature/
  );

  assert.equal(calls, 2);
});

test('expired authorization performs no wallet requests', async () => {
  const provider = wallet();
  const expired = input();

  expired.timestamp -= 300;

  await assert.rejects(
    approveReactionKey(provider, expired, signal()),
    /expired/
  );

  assert.equal(provider.calls.length, 0);
});

test('pre-aborted authorization performs no requests', async () => {
  const provider = wallet();
  const controller = new AbortController();

  controller.abort();

  await assert.rejects(
    approveReactionKey(provider, input(), controller.signal)
  );

  assert.equal(provider.calls.length, 0);
});

test('cancellation interrupts pending wallet approval', async () => {
  const controller = new AbortController();

  let notify;
  let complete;

  const entered = new Promise(resolve => {
    notify = resolve;
  });

  const response = new Promise(resolve => {
    complete = resolve;
  });

  let calls = 0;

  const provider = {
    async request({ method }) {
      calls++;

      if (method === 'eth_requestAccounts') {
        return [owner.address];
      }

      notify();
      return response;
    }
  };

  const pending = approveReactionKey(
    provider, input(), controller.signal
  );

  await entered;
  controller.abort();

  await assert.rejects(pending);

  complete('0x' + 'ab'.repeat(65));

  assert.equal(calls, 2);
});

test('large FIDs remain exact in wallet JSON', async () => {
  const provider = wallet();
  const fid = '18446744073709551615';

  await approveReactionKey(
    provider, input({ fid }), signal()
  );

  assert.equal(
    JSON.parse(provider.calls[1].params[1])
      .message.requestFid,
    fid
  );

  assert.equal(
    JSON.parse(provider.calls[2].params[1])
      .message.fid,
    fid
  );
});
