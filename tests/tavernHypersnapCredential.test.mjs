import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

import {
  generatePrivateKey,
  privateKeyToAccount
} from 'viem/accounts';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/tavern/hypersnapCredential.ts';
      export * from './src/tavern/credential.ts';
      export * from './src/tavern/presenceStatement.ts';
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
  buildHypersnapTavernMessage,
  createHypersnapTavernVerifier,
  encodeTavernCredential,
  verifyTavernCredential,
  signPresenceStatement,
  verifyAuthenticatedPresence,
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
  const wallet = privateKeyToAccount(
    generatePrivateKey()
  );

  const key = await createSessionKey();

  const unsigned = {
    network: 'hypersnap',
    fid: '21024',
    publicKey: key.publicKey,
    joinId: key.challenge,
    issuedAt: now,
    expiresAt: now + MAX_CREDENTIAL_AGE,
    proof: wallet.address.toLowerCase()
  };

  const signature = await wallet.signMessage({
    message: buildHypersnapTavernMessage(unsigned)
  });

  const credential = {
    ...unsigned,
    signature
  };

  let lookups = 0;

  const verifier = createHypersnapTavernVerifier(
    async (address, abortSignal) => {
      abortSignal.throwIfAborted();
      assert.equal(address, unsigned.proof);
      lookups++;
      return { fid: unsigned.fid };
    },
    clock
  );

  return {
    wallet,
    key,
    unsigned,
    credential,
    verifier,
    lookups: () => lookups
  };
}

async function authenticate(
  credential,
  verifier,
  abortSignal = signal(),
  getTime = clock
) {
  return verifyTavernCredential(
    encodeTavernCredential(credential, getTime()),
    verifier,
    abortSignal,
    getTime
  );
}

test('Hypersnap Tavern verifies real wallet and presence signatures',
  async () => {
    const f = await fixture();

    const verified = await authenticate(
      f.credential,
      f.verifier
    );

    assert.equal(verified.fid, '21024');
    assert.equal(verified.publicKey, f.key.publicKey);
    assert.equal(f.lookups(), 1);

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

test('Hypersnap Tavern signature binds all authorization fields',
  async () => {
    const f = await fixture();
    const foreign = await createSessionKey();

    for (const changed of [
      { fid: '4167' },
      { publicKey: foreign.publicKey },
      { joinId: foreign.challenge },
      { issuedAt: now - 1, expiresAt: now + 1000 },
      { expiresAt: now + 1000 },
      { proof: '0x' + 'ab'.repeat(20) }
    ]) {
      await assert.rejects(authenticate(
        { ...f.credential, ...changed },
        f.verifier
      ));
    }

    assert.equal(f.lookups(), 0);
  }
);

test('Hypersnap Tavern rejects signatures from another wallet',
  async () => {
    const f = await fixture();

    const foreign = privateKeyToAccount(
      generatePrivateKey()
    );

    const signature = await foreign.signMessage({
      message: buildHypersnapTavernMessage(f.unsigned)
    });

    await assert.rejects(
      authenticate(
        { ...f.credential, signature },
        f.verifier
      ),
      /wallet signature mismatch/
    );

    assert.equal(f.lookups(), 0);
  }
);

test('Hypersnap Tavern rejects ordinary authentication signatures',
  async () => {
    const f = await fixture();

    const signature = await f.wallet.signMessage({
      message:
        'Waystone requests identity authentication.\n' +
        'Read-only sign-in. No transactions or posting permissions.'
    });

    await assert.rejects(
      authenticate(
        { ...f.credential, signature },
        f.verifier
      ),
      /wallet signature mismatch/
    );

    assert.equal(f.lookups(), 0);
  }
);

test('Hypersnap Tavern rejects inconsistent custody ownership',
  async () => {
    const f = await fixture();

    const verifier = createHypersnapTavernVerifier(
      async () => ({ fid: '4167' }),
      clock
    );

    await assert.rejects(
      authenticate(f.credential, verifier),
      /custody identity mismatch/
    );
  }
);

test('Hypersnap Tavern fails closed on unavailable ownership',
  async () => {
    const f = await fixture();

    const verifier = createHypersnapTavernVerifier(
      async () => {
        throw new Error('Synthetic registry unavailable');
      },
      clock
    );

    await assert.rejects(
      authenticate(f.credential, verifier),
      /registry unavailable/
    );
  }
);

test('Hypersnap Tavern rejects cancellation during custody lookup',
  async () => {
    const f = await fixture();
    const controller = new AbortController();

    const verifier = createHypersnapTavernVerifier(
      async () => {
        controller.abort();
        return { fid: '21024' };
      },
      clock
    );

    await assert.rejects(authenticate(
      f.credential,
      verifier,
      controller.signal
    ));
  }
);

test('Hypersnap Tavern rejects expiration during custody lookup',
  async () => {
    const f = await fixture();

    let time = now;

    const verifier = createHypersnapTavernVerifier(
      async () => {
        time = f.credential.expiresAt;
        return { fid: '21024' };
      },
      () => time
    );

    await assert.rejects(authenticate(
      f.credential,
      verifier,
      signal(),
      () => time
    ));
  }
);
