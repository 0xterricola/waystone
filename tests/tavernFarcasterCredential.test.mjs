import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/tavern/farcasterCredential.ts';
      export * from './src/tavern/credential.ts';
      export * from './src/tavern/presenceStatement.ts';
      export * from './src/tavern/protocol.ts';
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
  identityNonce,
  createFarcasterTavernNonce,
  createFarcasterTavernVerifier,
  encodeTavernCredential,
  verifyTavernCredential,
  signPresenceStatement,
  verifyAuthenticatedPresence,
  TAVERN_AUDIENCE,
  MAX_CREDENTIAL_AGE
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;
const clock = () => now;
const signal = () => new AbortController().signal;

async function fixture() {
  const key = await createSessionKey();

  const credential = {
    network: 'farcaster',
    fid: '21024',
    publicKey: key.publicKey,
    joinId: key.challenge,
    issuedAt: now,
    expiresAt: now + MAX_CREDENTIAL_AGE,
    proof: 'Synthetic Tavern SIWF message',
    signature: '0x' + 'ab'.repeat(65)
  };

  const expectedNonce = await createFarcasterTavernNonce(
    key.publicKey,
    key.challenge
  );

  const response = {
    isError: false,
    success: true,
    fid: 21024,
    data: {
      uri: TAVERN_AUDIENCE,
      issuedAt: new Date(credential.issuedAt),
      expirationTime: new Date(credential.expiresAt)
    }
  };

  let calls = 0;

  // Synthetic SDK verification boundary.
  // Does not represent an actual verified SIWF signature.
  const client = {
    async verifySignInMessage(args) {
      calls++;

      assert.equal(args.nonce, expectedNonce);
      assert.equal(
        args.domain,
        new URL(TAVERN_AUDIENCE).host
      );
      assert.equal(args.message, credential.proof);
      assert.equal(args.signature, credential.signature);
      assert.equal(args.acceptAuthAddress, true);

      return response;
    }
  };

  const verifier = createFarcasterTavernVerifier(
    async () => client,
    clock
  );

  return {
    key,
    credential,
    response,
    client,
    verifier,
    expectedNonce,
    calls: () => calls
  };
}

async function authenticate(
  f,
  changed = {},
  abortSignal = signal()
) {
  return verifyTavernCredential(
    encodeTavernCredential({
      ...f.credential,
      ...changed
    }, now),
    f.verifier,
    abortSignal,
    clock
  );
}

test('Farcaster Tavern uses an independent key-bound nonce',
  async () => {
    const f = await fixture();
    const foreign = await createSessionKey();

    assert.match(f.expectedNonce, /^[0-9a-f]{64}$/);

    assert.notEqual(
      f.expectedNonce,
      await identityNonce(
        'farcaster',
        TAVERN_AUDIENCE,
        f.key.publicKey,
        f.key.challenge
      )
    );

    assert.notEqual(
      f.expectedNonce,
      await createFarcasterTavernNonce(
        foreign.publicKey,
        f.key.challenge
      )
    );

    assert.notEqual(
      f.expectedNonce,
      await createFarcasterTavernNonce(
        f.key.publicKey,
        foreign.challenge
      )
    );

    await assert.rejects(
      createFarcasterTavernNonce(
        'invalid',
        f.key.challenge
      )
    );
  }
);

test('Farcaster Tavern binds verified account to real P-256 presence',
  async () => {
    const f = await fixture();
    const verified = await authenticate(f);

    assert.equal(f.calls(), 1);
    assert.equal(verified.network, 'farcaster');
    assert.equal(verified.fid, '21024');

    const statement = {
      network: verified.network,
      fid: verified.fid,
      publicKey: verified.publicKey,
      credentialDigest: verified.credentialDigest,
      joinId: verified.joinId,
      sequence: 0,
      issuedAt: now,
      expiresAt: now + 60_000,
      kind: 'join'
    };

    const payload = await signPresenceStatement(
      statement,
      f.key.privateKey,
      now
    );

    assert.deepEqual(
      await verifyAuthenticatedPresence(
        payload,
        verified,
        signal(),
        clock
      ),
      statement
    );
  }
);

test('Farcaster Tavern rejects failed SDK verification',
  async () => {
    const f = await fixture();

    f.response.success = false;

    await assert.rejects(
      authenticate(f),
      /ownership verification failed/
    );
  }
);

test('Farcaster Tavern rejects incorrect signed audience',
  async () => {
    const f = await fixture();

    f.response.data.uri =
      'https://0xterricola.github.io/waystone/';

    await assert.rejects(
      authenticate(f),
      /signed authorization mismatch/
    );
  }
);

test('Farcaster Tavern requires exact signed timestamps',
  async () => {
    const f = await fixture();

    await assert.rejects(
      authenticate(f, { issuedAt: now - 1000,
        expiresAt: now + 1000 }),
      /signed authorization mismatch/
    );

    await assert.rejects(
      authenticate(f, { expiresAt: now + 1000 }),
      /signed authorization mismatch/
    );

    delete f.response.data.expirationTime;

    await assert.rejects(
      authenticate(f),
      /signed authorization mismatch/
    );
  }
);

test('Farcaster Tavern rejects foreign and invalid verified FIDs',
  async () => {
    const f = await fixture();

    for (const fid of [
      4167,
      0,
      -1,
      1.5,
      Number.MAX_SAFE_INTEGER + 1
    ]) {
      f.response.fid = fid;

      await assert.rejects(
        authenticate(f),
        /identity mismatch/
      );
    }
  }
);

test('Farcaster Tavern rejects altered session key challenges',
  async () => {
    const f = await fixture();
    const foreign = await createSessionKey();

    await assert.rejects(authenticate(f, {
      publicKey: foreign.publicKey
    }));

    await assert.rejects(authenticate(f, {
      joinId: foreign.challenge
    }));
  }
);

test('Farcaster Tavern rejects cancellation during SDK verification',
  async () => {
    const f = await fixture();
    const controller = new AbortController();

    f.verifier = createFarcasterTavernVerifier(
      async () => ({
        async verifySignInMessage() {
          controller.abort();
          return f.response;
        }
      }),
      clock
    );

    await assert.rejects(
      authenticate(f, {}, controller.signal)
    );
  }
);

test('Farcaster Tavern rejects expiration during SDK verification',
  async () => {
    const f = await fixture();

    let time = now;

    f.verifier = createFarcasterTavernVerifier(
      async () => ({
        async verifySignInMessage() {
          time = f.credential.expiresAt;
          return f.response;
        }
      }),
      () => time
    );

    await assert.rejects(authenticate(f));
  }
);

test('Farcaster Tavern does not initialize SDK for invalid credentials',
  async () => {
    const f = await fixture();

    let loads = 0;

    const verifier = createFarcasterTavernVerifier(
      async () => {
        loads++;
        return f.client;
      },
      clock
    );

    await assert.rejects(verifier({
      ...f.credential,
      network: 'hypersnap'
    }, signal()));

    assert.equal(loads, 0);
  }
);
