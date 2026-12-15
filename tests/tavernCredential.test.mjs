import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createHash } from 'node:crypto';

const compiled = await build({
  stdin: {
    contents: `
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
  encodeTavernCredential,
  decodeTavernCredential,
  verifyTavernCredential,
  verifyAuthenticatedPresence,
  signPresenceStatement,
  MAX_CREDENTIAL_AGE,
  MAX_CREDENTIAL_BYTES
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;
const clock = () => now;

function signal() {
  return new AbortController().signal;
}

function encode(value) {
  return new TextEncoder().encode(
    JSON.stringify(value)
  );
}

async function fixture(network = 'hypersnap') {
  const key = await createSessionKey();

  const credential = {
    network,
    fid: '21024',
    publicKey: key.publicKey,
    joinId: key.challenge,
    issuedAt: now,
    expiresAt: now + MAX_CREDENTIAL_AGE,
    proof: network === 'hypersnap'
      ? '0x' + 'ab'.repeat(20)
      : 'Synthetic SIWF fixture',
    signature: '0x' + 'cd'.repeat(65)
  };

  const bytes = encodeTavernCredential(
    credential, now
  );

  return { key, credential, bytes };
}

// Synthetic trusted-verifier fixture only.
// Native account verification is a separate checkpoint.
async function verifiedFixture(credential) {
  return {
    network: credential.network,
    fid: credential.fid,
    publicKey: credential.publicKey,
    joinId: credential.joinId,
    issuedAt: credential.issuedAt,
    expiresAt: credential.expiresAt
  };
}

async function authenticate(f) {
  return verifyTavernCredential(
    f.bytes,
    verifiedFixture,
    signal(),
    clock
  );
}

function statementFor(credential) {
  return {
    network: credential.network,
    fid: credential.fid,
    publicKey: credential.publicKey,
    credentialDigest: credential.credentialDigest,
    joinId: credential.joinId,
    sequence: 0,
    issuedAt: now,
    expiresAt: now + 60_000,
    kind: 'join'
  };
}

test('Tavern credentials round trip for both identity networks',
  async () => {
    for (const network of ['hypersnap', 'farcaster']) {
      const f = await fixture(network);

      assert.deepEqual(
        decodeTavernCredential(f.bytes, now),
        f.credential
      );

      const verified = await authenticate(f);

      assert.ok(Object.isFrozen(verified));
      assert.equal(verified.network, network);
      assert.equal(verified.publicKey, f.key.publicKey);

      assert.equal(
        verified.credentialDigest,
        createHash('sha256')
          .update(f.bytes)
          .digest('hex')
      );

      assert.equal('proof' in verified, false);
      assert.equal('signature' in verified, false);
    }
  }
);

test('Tavern credentials reject unverified ownership',
  async () => {
    const f = await fixture();

    await assert.rejects(
      verifyTavernCredential(
        f.bytes,
        async () => {
          throw new Error('Ownership verification failed');
        },
        signal(),
        clock
      ),
      /Ownership verification failed/
    );
  }
);

test('Tavern credentials reject mismatched verified fields',
  async () => {
    const f = await fixture();

    for (const altered of [
      { network: 'farcaster' },
      { fid: '4167' },
      { publicKey: (await createSessionKey()).publicKey },
      { joinId: 'ab'.repeat(32) },
      { issuedAt: now - 1 },
      { expiresAt: f.credential.expiresAt - 1 }
    ]) {
      await assert.rejects(
        verifyTavernCredential(
          f.bytes,
          async credential => ({
            ...await verifiedFixture(credential),
            ...altered
          }),
          signal(),
          clock
        ),
        /binding mismatch/
      );
    }
  }
);

test('Tavern credentials enforce lifetime and canonical encoding',
  async () => {
    const f = await fixture();
    const frame = JSON.parse(
      new TextDecoder().decode(f.bytes)
    );

    for (const [index, value] of [
      [0, 'foreign:credential'],
      [1, 2],
      [2, 'https://foreign.example/'],
      [3, '/foreign/1/tavern/json'],
      [4, 'unknown'],
      [5, 21024],
      [6, 'invalid'],
      [7, 'invalid'],
      [8, now + 1],
      [9, now + MAX_CREDENTIAL_AGE + 1],
      [10, 'invalid'],
      [11, 'invalid']
    ]) {
      const changed = [...frame];
      changed[index] = value;

      assert.throws(() =>
        decodeTavernCredential(encode(changed), now)
      );
    }

    assert.throws(() =>
      decodeTavernCredential(
        f.bytes, f.credential.expiresAt
      )
    );

    assert.throws(() =>
      decodeTavernCredential(
        new Uint8Array(MAX_CREDENTIAL_BYTES + 1),
        now
      )
    );

    assert.throws(() =>
      decodeTavernCredential(
        new TextEncoder().encode(' ' + JSON.stringify(frame)),
        now
      )
    );
  }
);

test('Tavern credential verification snapshots incoming bytes',
  async () => {
    const f = await fixture();

    const expectedDigest = createHash('sha256')
      .update(f.bytes)
      .digest('hex');

    const pending = authenticate(f);

    f.bytes.fill(0);

    assert.equal(
      (await pending).credentialDigest,
      expectedDigest
    );
  }
);

test('Tavern credentials reject expiration during verification',
  async () => {
    const f = await fixture();

    let time = now;

    await assert.rejects(
      verifyTavernCredential(
        f.bytes,
        async credential => {
          time = credential.expiresAt;
          return verifiedFixture(credential);
        },
        signal(),
        () => time
      )
    );
  }
);

test('Tavern credentials reject cancellation during verification',
  async () => {
    const f = await fixture();
    const controller = new AbortController();

    await assert.rejects(
      verifyTavernCredential(
        f.bytes,
        async credential => {
          controller.abort();
          return verifiedFixture(credential);
        },
        controller.signal,
        clock
      )
    );
  }
);

test('Authenticated presence requires a verified credential',
  async () => {
    const f = await fixture();
    const verified = await authenticate(f);

    const statement = statementFor(verified);

    const payload = await signPresenceStatement(
      statement,
      f.key.privateKey,
      now
    );

    assert.deepEqual(
      await verifyAuthenticatedPresence(
        payload, verified, signal(), clock
      ),
      statement
    );

    await assert.rejects(
      verifyAuthenticatedPresence(
        payload,
        {
          ...f.credential,
          credentialDigest: verified.credentialDigest
        },
        signal(),
        clock
      ),
      /Unverified Tavern credential/
    );
  }
);

test('Authenticated presence rejects valid signatures with foreign claims',
  async () => {
    const f = await fixture();
    const verified = await authenticate(f);

    for (const changed of [
      { network: 'farcaster' },
      { fid: '4167' },
      { joinId: 'ef'.repeat(32) },
      { credentialDigest: 'ab'.repeat(32) }
    ]) {
      const payload = await signPresenceStatement(
        {
          ...statementFor(verified),
          ...changed
        },
        f.key.privateKey,
        now
      );

      await assert.rejects(
        verifyAuthenticatedPresence(
          payload, verified, signal(), clock
        ),
        /credential mismatch/
      );
    }
  }
);

test('Authenticated presence cannot outlive its credential',
  async () => {
    const f = await fixture();
    const verified = await authenticate(f);

    const late = verified.expiresAt - 30_000;

    const payload = await signPresenceStatement(
      {
        ...statementFor(verified),
        issuedAt: late,
        expiresAt: late + 60_000
      },
      f.key.privateKey,
      late
    );

    await assert.rejects(
      verifyAuthenticatedPresence(
        payload, verified, signal(), () => late
      ),
      /credential mismatch/
    );
  }
);

test('Authenticated presence rejects statements predating authorization',
  async () => {
    const f = await fixture();
    const verified = await authenticate(f);

    const payload = await signPresenceStatement(
      {
        ...statementFor(verified),
        issuedAt: now - 1,
        expiresAt: now + 59_999
      },
      f.key.privateKey,
      now
    );

    await assert.rejects(
      verifyAuthenticatedPresence(
        payload, verified, signal(), clock
      ),
      /credential mismatch/
    );
  }
);
