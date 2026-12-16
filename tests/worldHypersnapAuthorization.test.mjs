import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { hexToString } from 'viem';

import {
  generatePrivateKey,
  privateKeyToAccount
} from 'viem/accounts';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/world/hypersnapAuthorization.ts';
      export * from './src/world/credential.ts';
      export * from './src/world/locationFrame.ts';
      export * from './src/world/destination.ts';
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
  authorizeHypersnapWorld,
  verifyWorldLocationFrame,
  atlasDestination,
  MAX_CREDENTIAL_AGE
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;

function fixture() {
  const wallet = privateKeyToAccount(
    generatePrivateKey()
  );

  const calls = [];
  let lookups = 0;
  let time = now;
  let current = true;
  let account = wallet.address;
  let beforeSign;

  const controller = new AbortController();

  const request = {
    identity: {
      network: 'hypersnap',
      fid: '21024'
    },
    sessionExpiresAt: now + 3600_000,
    publicDisclosureAccepted: true,
    isCurrent: () => current,
    signal: controller.signal
  };

  const provider = {
    async request({ method, params }) {
      calls.push(method);

      if (
        method === 'eth_requestAccounts' ||
        method === 'eth_accounts'
      ) {
        return [account];
      }

      if (method === 'personal_sign') {
        assert.equal(
          params[1],
          wallet.address.toLowerCase()
        );

        const message = hexToString(params[0]);

        assert.match(
          message,
          /Waystone requests World authorization/
        );

        assert.match(
          message,
          /Public network observers may retain/
        );

        if (beforeSign) await beforeSign();

        return wallet.signMessage({ message });
      }

      assert.fail('Unexpected wallet method');
    }
  };

  const resolve = async (address, signal) => {
    signal.throwIfAborted();

    assert.equal(
      address,
      wallet.address.toLowerCase()
    );

    lookups++;

    return { fid: '21024' };
  };

  return {
    request,
    provider,
    controller,
    calls,
    resolve,
    lookups: () => lookups,
    clock: () => time,

    setTime(value) {
      time = value;
    },

    setCurrent(value) {
      current = value;
    },

    setAccount(value) {
      account = value;
    },

    beforeSign(callback) {
      beforeSign = callback;
    }
  };
}

function authorize(f) {
  return authorizeHypersnapWorld(
    f.provider,
    f.request,
    f.resolve,
    f.clock
  );
}

test('World authorization creates verified fresh session keys',
  async () => {
    const f = fixture();

    const first = await authorize(f);
    const second = await authorize(f);

    assert.equal(first.credential.fid, '21024');
    assert.equal('privateKey' in first, false);

    assert.notEqual(
      first.credential.publicKey,
      second.credential.publicKey
    );

    assert.notEqual(
      first.credential.joinId,
      second.credential.joinId
    );

    assert.equal(
      first.credential.expiresAt,
      now + MAX_CREDENTIAL_AGE
    );

    assert.equal(f.lookups(), 4);

    assert.deepEqual(f.calls, [
      'eth_requestAccounts',
      'personal_sign',
      'eth_accounts',
      'eth_requestAccounts',
      'personal_sign',
      'eth_accounts'
    ]);

    const payload = await first.signOccupancy(
      atlasDestination()
    );

    const verified = await verifyWorldLocationFrame(
      payload,
      async credential => credential,
      f.request.signal,
      f.clock
    );

    assert.equal(verified.statement.fid, '21024');
    assert.equal(verified.statement.sequence, 0);

    assert.equal(
      verified.credential.credentialDigest,
      first.credential.credentialDigest
    );

    assert.equal(
      verified.statement.state.destination.kind,
      'atlas'
    );

    first.dispose();
    second.dispose();
  }
);

test('World authorization requires consent before wallet access',
  async () => {
    const f = fixture();

    f.request.publicDisclosureAccepted = false;

    await assert.rejects(
      authorize(f),
      /consent required/
    );

    assert.equal(f.calls.length, 0);
    assert.equal(f.lookups(), 0);
  }
);

test('World authorization rejects stale identity selection',
  async () => {
    const f = fixture();

    f.setCurrent(false);

    await assert.rejects(authorize(f));

    assert.equal(f.calls.length, 0);
  }
);

test('World authorization rejects wrong account before signing',
  async () => {
    const f = fixture();

    f.request.identity.fid = '4167';

    await assert.rejects(
      authorize(f),
      /account mismatch/
    );

    assert.deepEqual(f.calls, [
      'eth_requestAccounts'
    ]);
  }
);

test('World authorization cannot outlive the selected session',
  async () => {
    const f = fixture();

    f.request.sessionExpiresAt = now + 120_000;

    const result = await authorize(f);

    assert.equal(
      result.credential.expiresAt,
      f.request.sessionExpiresAt
    );
  }
);

test('World authorization rejects wallet approval failure',
  async () => {
    const f = fixture();

    f.beforeSign(() => {
      throw new Error('Synthetic approval rejected');
    });

    await assert.rejects(
      authorize(f),
      /approval rejected/
    );

    assert.equal(f.lookups(), 1);
  }
);

test('World authorization rejects cancellation during approval',
  async () => {
    const f = fixture();

    f.beforeSign(() => {
      f.controller.abort();
    });

    await assert.rejects(authorize(f));

    assert.equal(f.lookups(), 1);
  }
);

test('World authorization rejects identity changes during approval',
  async () => {
    const f = fixture();

    f.beforeSign(() => {
      f.setCurrent(false);
    });

    await assert.rejects(
      authorize(f),
      /context expired or changed/
    );

    assert.equal(f.lookups(), 1);
  }
);

test('World authorization rejects wallet changes after signing',
  async () => {
    const f = fixture();

    f.beforeSign(() => {
      f.setAccount('0x' + 'ef'.repeat(20));
    });

    await assert.rejects(
      authorize(f),
      /wallet account changed/
    );
  }
);

test('World authorization rejects custody changes during approval',
  async () => {
    const f = fixture();
    let calls = 0;

    f.resolve = async () => ({
      fid: ++calls === 1 ? '21024' : '4167'
    });

    await assert.rejects(
      authorize(f),
      /custody identity mismatch/
    );
  }
);

test('World authorization rejects expiration during approval',
  async () => {
    const f = fixture();

    f.beforeSign(() => {
      f.setTime(now + MAX_CREDENTIAL_AGE);
    });

    await assert.rejects(authorize(f));
  }
);

test('World approval lifetime is separate from visit lifetime',
  async () => {
    const f = fixture();
    const approval = new AbortController();

    f.request.approvalSignal = approval.signal;

    const authorization = await authorize(f);

    approval.abort();

    assert.equal(authorization.isActive(), true);

    await authorization.signOccupancy(atlasDestination());

    f.controller.abort();

    assert.equal(authorization.isActive(), false);
  }
);

test('World pairing cancellation rejects late wallet approval',
  async () => {
    const f = fixture();
    const approval = new AbortController();

    f.request.approvalSignal = approval.signal;

    f.beforeSign(() => approval.abort());

    await assert.rejects(authorize(f));

    assert.equal(f.lookups(), 1);
  }
);
