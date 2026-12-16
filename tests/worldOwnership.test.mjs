import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { pathToFileURL } from 'node:url';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { privateKeyToAccount } from 'viem/accounts';

const directory = await mkdtemp(
  join(process.cwd(), '.world-ownership-test-')
);

test.after(async () => {
  await rm(directory, {
    recursive: true,
    force: true
  });
});

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/world/credential.ts';
      export * from './src/world/protocol.ts';
      export * from './src/world/hypersnapCredential.ts';
      export * from './src/world/farcasterCredential.ts';

      export {
        buildHypersnapTavernMessage,
        createHypersnapTavernVerifier
      } from './src/tavern/hypersnapCredential.ts';

      export {
        createFarcasterTavernNonce,
        createFarcasterTavernVerifier
      } from './src/tavern/farcasterCredential.ts';

      export {
        encodeTavernCredential,
        verifyTavernCredential
      } from './src/tavern/credential.ts';

      export * from './src/auth/identity.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  bundle: true,
  platform: 'node',
  format: 'esm',
  packages: 'external',
  write: false,
  logLevel: 'silent'
});

const modulePath = join(directory, 'ownership.mjs');

await writeFile(
  modulePath,
  compiled.outputFiles[0].text
);

const {
  createSessionKey,
  encodeWorldCredential,
  verifyWorldCredential,
  encodeTavernCredential,
  verifyTavernCredential,
  buildHypersnapWorldMessage,
  buildHypersnapTavernMessage,
  createHypersnapWorldVerifier,
  createHypersnapTavernVerifier,
  createFarcasterWorldNonce,
  createFarcasterTavernNonce,
  createFarcasterWorldVerifier,
  createFarcasterTavernVerifier,
  WORLD_AUDIENCE
} = await import(pathToFileURL(modulePath).href);

const now = 1800000000000;
const clock = () => now;

// Public synthetic test key. Never fund this account.
const account = privateKeyToAccount(
  '0x' + '11'.repeat(32)
);

async function fixture(network = 'hypersnap') {
  const key = await createSessionKey();

  return {
    signal: new AbortController().signal,
    credential: {
      network,
      fid: '21024',
      publicKey: key.publicKey,
      joinId: key.challenge,
      issuedAt: now,
      expiresAt: now + 180000,
      proof: network === 'hypersnap'
        ? account.address.toLowerCase()
        : 'Synthetic SIWF'
    }
  };
}

function custody(fid = '21024') {
  return async address => {
    assert.equal(
      address,
      account.address.toLowerCase()
    );
    return { fid };
  };
}

async function signWorld(credential) {
  return {
    ...credential,
    signature: await account.signMessage({
      message: buildHypersnapWorldMessage(credential)
    })
  };
}

async function signTavern(credential) {
  return {
    ...credential,
    signature: await account.signMessage({
      message: buildHypersnapTavernMessage(credential)
    })
  };
}

test('World wallet disclosure explicitly authorizes public occupancy',
  async () => {
    const { credential } = await fixture();
    const message = buildHypersnapWorldMessage(credential);

    assert.match(message, /public multiplayer world occupancy/);
    assert.match(message, /selected world will be publicly disclosed/);
    assert.match(message, /does not grant Tavern permissions/);
    assert.ok(message.includes(WORLD_AUDIENCE));
  }
);

test('Real Hypersnap wallet signature verifies World ownership',
  async () => {
    const { credential, signal } = await fixture();

    const signed = await signWorld(credential);

    const verified = await verifyWorldCredential(
      encodeWorldCredential(signed, now),
      createHypersnapWorldVerifier(custody(), clock),
      signal,
      clock
    );

    assert.equal(verified.fid, credential.fid);
    assert.equal(verified.publicKey, credential.publicKey);
  }
);

test('Rewrapped Tavern signature cannot authorize World occupancy',
  async () => {
    const { credential, signal } = await fixture();
    const signed = await signTavern(credential);

    let lookups = 0;

    await assert.rejects(() =>
      verifyWorldCredential(
        encodeWorldCredential(signed, now),
        createHypersnapWorldVerifier(async () => {
          lookups++;
          return {fid: credential.fid};
        }, clock),
        signal,
        clock
      )
    );

    assert.equal(lookups, 0);
  }
);

test('Rewrapped World signature cannot authorize Tavern',
  async () => {
    const { credential, signal } = await fixture();
    const signed = await signWorld(credential);

    let lookups = 0;

    await assert.rejects(() =>
      verifyTavernCredential(
        encodeTavernCredential(signed, now),
        createHypersnapTavernVerifier(async () => {
          lookups++;
          return {fid: credential.fid};
        }, clock),
        signal,
        clock
      )
    );

    assert.equal(lookups, 0);
  }
);

test('World wallet signature binds all credential fields',
  async () => {
    const { credential, signal } = await fixture();
    const signed = await signWorld(credential);
    const foreign = await createSessionKey();

    for (const changes of [
      {fid: '42'},
      {publicKey: foreign.publicKey},
      {joinId: foreign.challenge},
      {issuedAt: now - 1},
      {expiresAt: now + 10000},
      {proof: '0x' + 'ab'.repeat(20)}
    ]) {
      await assert.rejects(() =>
        verifyWorldCredential(
          encodeWorldCredential(
            {...signed, ...changes}, now
          ),
          createHypersnapWorldVerifier(custody(), clock),
          signal,
          clock
        )
      );
    }
  }
);

test('World ownership rejects foreign custody identity',
  async () => {
    const { credential, signal } = await fixture();
    const signed = await signWorld(credential);

    await assert.rejects(() =>
      verifyWorldCredential(
        encodeWorldCredential(signed, now),
        createHypersnapWorldVerifier(custody('42'), clock),
        signal,
        clock
      )
    );
  }
);

test('World ownership rejects cancellation during custody lookup',
  async () => {
    const { credential } = await fixture();
    const signed = await signWorld(credential);
    const controller = new AbortController();

    await assert.rejects(() =>
      verifyWorldCredential(
        encodeWorldCredential(signed, now),
        createHypersnapWorldVerifier(async () => {
          controller.abort();
          return {fid: credential.fid};
        }, clock),
        controller.signal,
        clock
      )
    );
  }
);

test('Farcaster World nonce is independent of Tavern scope',
  async () => {
    const { credential } = await fixture('farcaster');

    const args = [
      credential.publicKey,
      credential.joinId
    ];

    const world = await createFarcasterWorldNonce(...args);
    const tavern = await createFarcasterTavernNonce(...args);

    assert.match(world, /^[0-9a-f]{64}$/);
    assert.notEqual(world, tavern);
    assert.equal(
      await createFarcasterWorldNonce(...args),
      world
    );
  }
);

test('Farcaster World nonce binds session key and join ID',
  async () => {
    const { credential } = await fixture('farcaster');
    const foreign = await createSessionKey();

    const original = await createFarcasterWorldNonce(
      credential.publicKey,
      credential.joinId
    );

    assert.notEqual(
      await createFarcasterWorldNonce(
        foreign.publicKey,
        credential.joinId
      ),
      original
    );

    assert.notEqual(
      await createFarcasterWorldNonce(
        credential.publicKey,
        foreign.challenge
      ),
      original
    );
  }
);

function farcasterClient(credential, overrides = {}) {
  return async () => ({
    async verifySignInMessage(request) {
      const expected = await createFarcasterWorldNonce(
        credential.publicKey,
        credential.joinId
      );

      assert.equal(request.nonce, expected);
      assert.equal(request.domain, new URL(WORLD_AUDIENCE).host);
      assert.equal(request.message, credential.proof);
      assert.equal(request.signature, credential.signature);

      return {
        isError: false,
        success: true,
        fid: Number(credential.fid),
        data: {
          uri: WORLD_AUDIENCE,
          issuedAt: new Date(credential.issuedAt),
          expirationTime: new Date(credential.expiresAt)
        },
        ...overrides
      };
    }
  });
}

test('Farcaster verifier enforces World challenge',
  async () => {
    const { credential, signal } = await fixture('farcaster');

    const signed = {
      ...credential,
      signature: '0x' + 'ab'.repeat(65)
    };

    const verified = await verifyWorldCredential(
      encodeWorldCredential(signed, now),
      createFarcasterWorldVerifier(
        farcasterClient(signed), clock
      ),
      signal,
      clock
    );

    assert.equal(verified.network, 'farcaster');
    assert.equal(verified.fid, credential.fid);
  }
);

test('Farcaster World verifier rejects foreign URI and lifetime',
  async () => {
    const { credential, signal } = await fixture('farcaster');

    const signed = {
      ...credential,
      signature: '0x' + 'ab'.repeat(65)
    };

    const data = {
      uri: WORLD_AUDIENCE,
      issuedAt: new Date(signed.issuedAt),
      expirationTime: new Date(signed.expiresAt)
    };

    for (const overrides of [
      {
        data: {
          ...data,
          uri: WORLD_AUDIENCE.replace(
            'purpose=world',
            'purpose=tavern'
          )
        }
      },
      {data: {...data, issuedAt: new Date(now - 1)}},
      {data: {...data, expirationTime: new Date(now + 10000)}},
      {fid: 42},
      {success: false},
      {isError: true}
    ]) {
      await assert.rejects(() =>
        verifyWorldCredential(
          encodeWorldCredential(signed, now),
          createFarcasterWorldVerifier(
            farcasterClient(signed, overrides), clock
          ),
          signal,
          clock
        )
      );
    }
  }
);

test('Farcaster Tavern verifier cannot consume World challenge',
  async () => {
    const { credential, signal } = await fixture('farcaster');

    const signed = {
      ...credential,
      signature: '0x' + 'ab'.repeat(65)
    };

    await assert.rejects(() =>
      verifyTavernCredential(
        encodeTavernCredential(signed, now),
        createFarcasterTavernVerifier(
          farcasterClient(signed), clock
        ),
        signal,
        clock
      )
    );
  }
);
