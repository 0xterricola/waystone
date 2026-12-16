import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/world/credential.ts';
      export * from './src/world/protocol.ts';
      export {
        encodeTavernCredential,
        decodeTavernCredential,
        verifyTavernCredential,
        isVerifiedTavernCredential
      } from './src/tavern/credential.ts';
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
  encodeWorldCredential,
  decodeWorldCredential,
  verifyWorldCredential,
  isVerifiedWorldCredential,
  encodeTavernCredential,
  decodeTavernCredential,
  verifyTavernCredential,
  isVerifiedTavernCredential,
  WORLD_AUDIENCE,
  WORLD_CONTENT_TOPIC,
  WORLD_CREDENTIAL_DOMAIN
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;

async function fixture() {
  const key = await createSessionKey();

  const credential = {
    network: 'hypersnap',
    fid: '21024',
    publicKey: key.publicKey,
    joinId: key.challenge,
    issuedAt: now,
    expiresAt: now + 180000,
    proof: '0x' + 'ab'.repeat(20),
    signature: '0x' + 'cd'.repeat(65)
  };

  return {
    credential,
    bytes: encodeWorldCredential(
      credential, now
    ),
    signal: new AbortController().signal
  };
}

test('World credentials have a dedicated canonical wire scope', async () => {
  const f = await fixture();

  assert.deepEqual(
    decodeWorldCredential(f.bytes, now),
    f.credential
  );

  const wire = JSON.parse(
    new TextDecoder().decode(f.bytes)
  );

  assert.equal(wire[0], WORLD_CREDENTIAL_DOMAIN);
  assert.equal(wire[2], WORLD_AUDIENCE);
  assert.equal(wire[3], WORLD_CONTENT_TOPIC);
});

test('World and Tavern credential encodings cannot cross scopes', async () => {
  const f = await fixture();

  const tavern = encodeTavernCredential(
    f.credential, now
  );

  assert.throws(() =>
    decodeWorldCredential(tavern, now)
  );

  assert.throws(() =>
    decodeTavernCredential(f.bytes, now)
  );

  let lookups = 0;

  await assert.rejects(() =>
    verifyWorldCredential(
      tavern,
      async c => {
        lookups++;
        return c;
      },
      f.signal,
      () => now
    )
  );

  assert.equal(lookups, 0);
});

test('World and Tavern verification brands are independent', async () => {
  const f = await fixture();

  // Synthetic ownership verification only.
  const world = await verifyWorldCredential(
    f.bytes,
    async c => c,
    f.signal,
    () => now
  );

  const tavern = await verifyTavernCredential(
    encodeTavernCredential(
      f.credential, now
    ),
    async c => c,
    f.signal,
    () => now
  );

  assert.equal(isVerifiedWorldCredential(world), true);
  assert.equal(isVerifiedWorldCredential(tavern), false);

  assert.equal(isVerifiedTavernCredential(tavern), true);
  assert.equal(isVerifiedTavernCredential(world), false);

  assert.notEqual(
    world.credentialDigest,
    tavern.credentialDigest
  );

  assert.equal(
    isVerifiedWorldCredential({...world}),
    false
  );

  assert.equal(Object.isFrozen(world), true);
  assert.equal('proof' in world, false);
  assert.equal('signature' in world, false);
});

test('World ownership verifier cannot substitute credential bindings', async () => {
  const f = await fixture();

  for (const changes of [
    {network: 'farcaster'},
    {fid: '42'},
    {publicKey: '04' + 'aa'.repeat(64)},
    {joinId: 'aa'.repeat(32)},
    {issuedAt: now - 1},
    {expiresAt: now + 10000}
  ]) {
    await assert.rejects(() =>
      verifyWorldCredential(
        f.bytes,
        async c => ({...c, ...changes}),
        f.signal,
        () => now
      )
    );
  }
});

test('World verification rejects expiration during ownership lookup', async () => {
  const f = await fixture();

  let time = now;

  await assert.rejects(() =>
    verifyWorldCredential(
      f.bytes,
      async c => {
        time = c.expiresAt;
        return c;
      },
      f.signal,
      () => time
    )
  );
});

test('World verification rejects cancellation during ownership lookup', async () => {
  const f = await fixture();
  const controller = new AbortController();

  await assert.rejects(() =>
    verifyWorldCredential(
      f.bytes,
      async c => {
        controller.abort();
        return c;
      },
      controller.signal,
      () => now
    )
  );
});

test('World credential verification snapshots incoming bytes', async () => {
  const f = await fixture();

  const pending = verifyWorldCredential(
    f.bytes,
    async c => c,
    f.signal,
    () => now
  );

  f.bytes.fill(0);

  const verified = await pending;

  assert.equal(verified.fid, f.credential.fid);
  assert.equal(isVerifiedWorldCredential(verified), true);
});

test('World credentials reject malformed canonical encoding', async () => {
  const f = await fixture();

  const text = new TextDecoder().decode(f.bytes);

  for (const altered of [
    ' ' + text,
    text + '\n',
    '\ufeff' + text,
    'x'.repeat(12289)
  ]) {
    assert.throws(() =>
      decodeWorldCredential(
        new TextEncoder().encode(altered),
        now
      )
    );
  }
});
