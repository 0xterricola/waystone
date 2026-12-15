import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

import {
  createSiweMessage,
  parseSiweMessage
} from 'viem/siwe';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/tavern/farcasterAuthorization.ts';
      export * from './src/tavern/credential.ts';
      export * from './src/tavern/protocol.ts';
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
  beginFarcasterTavernAuthorization,
  decodeTavernCredential,
  TAVERN_AUDIENCE,
  MAX_CREDENTIAL_AGE
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;

function fixture() {
  let time = now;
  let current = true;
  let channel;
  let pending = false;
  let fid = 21024;
  let lifetimeOverride;
  let beforeVerify;

  const calls = [];
  const controller = new AbortController();

  const request = {
    identity: {
      network: 'farcaster',
      fid: '21024'
    },
    sessionExpiresAt: now + 3600_000,
    publicDisclosureAccepted: true,
    isCurrent: () => current,
    signal: controller.signal
  };

  const client = {
    async createChannel(args) {
      calls.push('create');

      channel = args;

      assert.equal(args.siweUri, TAVERN_AUDIENCE);
      assert.equal(
        args.domain,
        new URL(TAVERN_AUDIENCE).host
      );

      assert.match(args.nonce, /^[0-9a-f]{64}$/);

      return {
        isError: false,
        response: { ok: true },
        data: {
          nonce: args.nonce,
          channelToken: 'synthetic-channel',
          url:
            'https://farcaster.xyz/~/siwf?' +
            'channelToken=synthetic-channel'
        }
      };
    },

    async status(args) {
      calls.push('status');

      assert.equal(
        args.channelToken,
        'synthetic-channel'
      );

      if (pending) {
        return {
          isError: false,
          response: { ok: true },
          data: { state: 'pending' }
        };
      }

      const message = createSiweMessage({
        address: '0x' + '11'.repeat(20),
        chainId: 10,
        domain: channel.domain,
        uri: channel.siweUri,
        nonce: channel.nonce,
        version: '1',
        issuedAt: new Date(now),
        expirationTime: new Date(
          lifetimeOverride ??
          channel.expirationTime
        )
      });

      return {
        isError: false,
        response: { ok: true },
        data: {
          state: 'completed',
          nonce: channel.nonce,
          message,
          signature: '0x' + 'ab'.repeat(65)
        }
      };
    },

    // Synthetic SDK verification boundary.
    async verifySignInMessage(args) {
      calls.push('verify');

      assert.equal(args.nonce, channel.nonce);

      if (beforeVerify) {
        await beforeVerify();
      }

      const parsed = parseSiweMessage(args.message);

      return {
        isError: false,
        success: true,
        fid,
        data: {
          uri: parsed.uri,
          issuedAt: parsed.issuedAt,
          expirationTime: parsed.expirationTime
        }
      };
    }
  };

  return {
    client,
    request,
    calls,
    controller,
    clock: () => time,

    setPending(value) {
      pending = value;
    },

    setTime(value) {
      time = value;
    },

    setCurrent(value) {
      current = value;
    },

    setFid(value) {
      fid = value;
    },

    setExpiration(value) {
      lifetimeOverride = value;
    },

    beforeVerify(callback) {
      beforeVerify = callback;
    }
  };
}

function begin(f) {
  return beginFarcasterTavernAuthorization(
    f.request,
    async () => f.client,
    f.clock
  );
}

test('Farcaster Tavern issues fresh verified credentials',
  async () => {
    const f = fixture();

    const first = await begin(f);

    assert.match(first.url, /^https:\/\/farcaster\.xyz\//);

    f.setPending(true);
    assert.equal(await first.poll(), null);

    f.setPending(false);

    const authorization = await first.poll();

    assert.equal(
      authorization.credential.fid,
      '21024'
    );

    assert.equal(
      'privateKey' in authorization,
      false
    );

    assert.equal(
      authorization.credential.expiresAt,
      now + MAX_CREDENTIAL_AGE
    );

    const copy = authorization.copyCredentialBytes();
    copy.fill(0);

    assert.equal(
      decodeTavernCredential(
        authorization.copyCredentialBytes(),
        now
      ).fid,
      '21024'
    );

    await assert.rejects(first.poll());

    const second = await begin(f);
    const replacement = await second.poll();

    assert.notEqual(
      authorization.credential.publicKey,
      replacement.credential.publicKey
    );

    assert.notEqual(
      authorization.credential.joinId,
      replacement.credential.joinId
    );

    first.close();
    second.close();

    assert.equal(authorization.isActive(), true);
    assert.equal(replacement.isActive(), true);

    await authorization.signPresence('join');

    authorization.dispose();
    replacement.dispose();
  }
);

test('Farcaster Tavern requires disclosure consent',
  async () => {
    const f = fixture();
    f.request.publicDisclosureAccepted = false;

    await assert.rejects(begin(f), /consent required/);
    assert.equal(f.calls.length, 0);
  }
);

test('Farcaster Tavern rejects stale identity selection',
  async () => {
    const f = fixture();
    f.setCurrent(false);

    await assert.rejects(begin(f));
    assert.equal(f.calls.length, 0);
  }
);

test('Farcaster Tavern rejects an unexpected approved FID',
  async () => {
    const f = fixture();
    const attempt = await begin(f);

    f.setFid(4167);

    await assert.rejects(
      attempt.poll(),
      /identity mismatch/
    );

    await assert.rejects(attempt.poll());
  }
);

test('Farcaster Tavern binds expiration to selected session',
  async () => {
    const f = fixture();

    f.request.sessionExpiresAt = now + 120_000;

    const attempt = await begin(f);
    const result = await attempt.poll();

    assert.equal(
      result.credential.expiresAt,
      f.request.sessionExpiresAt
    );
  }
);

test('Farcaster Tavern rejects extended signed expiration',
  async () => {
    const f = fixture();
    const attempt = await begin(f);

    f.setExpiration(now + MAX_CREDENTIAL_AGE + 1);

    await assert.rejects(
      attempt.poll(),
      /authorization lifetime/
    );

    assert.equal(f.calls.includes('verify'), false);
  }
);

test('Farcaster Tavern rejects a changed identity context',
  async () => {
    const f = fixture();
    const attempt = await begin(f);

    f.setCurrent(false);

    await assert.rejects(attempt.poll());
    assert.deepEqual(f.calls, ['create']);
  }
);

test('Farcaster Tavern rejects expired QR attempts',
  async () => {
    const f = fixture();
    const attempt = await begin(f);

    f.setTime(attempt.deadline);

    await assert.rejects(attempt.poll());
    assert.deepEqual(f.calls, ['create']);
  }
);

test('Farcaster Tavern rejects cancellation during verification',
  async () => {
    const f = fixture();
    const attempt = await begin(f);

    f.beforeVerify(() => f.controller.abort());

    await assert.rejects(attempt.poll());
    await assert.rejects(attempt.poll());
  }
);

test('Farcaster Tavern rejects dismissal during verification',
  async () => {
    const f = fixture();
    const attempt = await begin(f);

    f.beforeVerify(() => attempt.close());

    await assert.rejects(attempt.poll());
  }
);

test('Farcaster Tavern rejects concurrent polling',
  async () => {
    const f = fixture();
    const attempt = await begin(f);

    const first = attempt.poll();

    await assert.rejects(attempt.poll());

    assert.equal(
      (await first).credential.fid,
      '21024'
    );

    assert.equal(
      f.calls.filter(call => call === 'status').length,
      1
    );
  }
);

test('Farcaster Tavern rejects untrusted QR destinations',
  async () => {
    const f = fixture();

    const original = f.client.createChannel;

    f.client.createChannel = async args => {
      const response = await original(args);

      response.data.url =
        'https://foreign.example/~/siwf?' +
        'channelToken=synthetic-channel';

      return response;
    };

    await assert.rejects(
      begin(f),
      /Untrusted Farcaster sign-in link/
    );
  }
);
