import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/tavern/conversationFrame.ts';
      export * from './src/tavern/presenceFrame.ts';
      export * from './src/tavern/authorization.ts';
      export * from './src/tavern/credential.ts';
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
  createTavernAuthorization,
  encodeTavernCredential,
  verifyTavernCredential,
  encodeTavernConversationFrame: encode,
  verifyTavernConversationFrame: verify,
  decodeTavernConversationFrame: decode,
  isAuthenticatedConversationFrame,
  encodeTavernPresenceFrame,
  verifyTavernPresenceFrame
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;
const clock = () => now;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function participant(t, fid = '21024') {
  const controller = new AbortController();
  const key = await createSessionKey();

  const bytes = encodeTavernCredential({
    network: 'hypersnap',
    fid,
    publicKey: key.publicKey,
    joinId: key.challenge,
    issuedAt: now,
    expiresAt: now + 180000,
    proof: '0x' + 'ab'.repeat(20),
    signature: '0x' + 'cd'.repeat(65)
  }, now);

  const credential = await verifyTavernCredential(
    bytes,
    async c => c,
    controller.signal,
    clock
  );

  const auth = createTavernAuthorization(
    credential,
    key.privateKey,
    bytes,
    {
      signal: controller.signal,
      isCurrent: () => !controller.signal.aborted,
      clock
    }
  );

  t.after(() => {
    controller.abort();
    auth.dispose();
  });

  const join = await auth.signPresence('join');

  const statement = await auth.signConversation(
    'Welcome to the Tavern!'
  );

  return {
    auth,
    bytes,
    join,
    statement,
    credential,
    signal: controller.signal,
    frame: encode(bytes, statement)
  };
}

test('Conversation envelope verifies account and session binding', async t => {
  const h = await participant(t);

  let lookups = 0;

  const result = await verify(
    h.frame,
    async c => {
      lookups++;
      return c;
    },
    h.signal,
    clock
  );

  assert.equal(lookups, 1);
  assert.equal(result.statement.text, 'Welcome to the Tavern!');
  assert.equal(result.statement.fid, '21024');

  assert.equal(
    result.credential.credentialDigest,
    h.credential.credentialDigest
  );

  assert.equal(
    isAuthenticatedConversationFrame(result),
    true
  );

  assert.equal(
    isAuthenticatedConversationFrame({ ...result }),
    false
  );

  assert.equal(Object.isFrozen(result), true);
});

test('Conversation rejects credential substitution before ownership lookup', async t => {
  const a = await participant(t);
  const b = await participant(t, '21025');

  let lookups = 0;

  await assert.rejects(() =>
    verify(
      encode(b.bytes, a.statement),
      async c => {
        lookups++;
        return c;
      },
      a.signal,
      clock
    )
  );

  assert.equal(lookups, 0);
});

test('Conversation rejects tampered text before ownership lookup', async t => {
  const h = await participant(t);

  const fields = JSON.parse(
    decoder.decode(h.statement)
  );

  fields[12] = 'Forged message';

  let lookups = 0;

  await assert.rejects(() =>
    verify(
      encode(
        h.bytes,
        encoder.encode(JSON.stringify(fields))
      ),
      async c => {
        lookups++;
        return c;
      },
      h.signal,
      clock
    )
  );

  assert.equal(lookups, 0);
});

test('Conversation requires successful ownership verification', async t => {
  const h = await participant(t);

  await assert.rejects(() =>
    verify(
      h.frame,
      async () => {
        throw Error('Ownership rejected');
      },
      h.signal,
      clock
    )
  );

  await assert.rejects(() =>
    verify(
      h.frame,
      async c => ({
        ...c,
        fid: '21025'
      }),
      h.signal,
      clock
    )
  );
});

test('Conversation and presence envelopes cannot be interchanged', async t => {
  const h = await participant(t);

  const presence = encodeTavernPresenceFrame(
    h.bytes,
    h.join
  );

  await assert.rejects(() =>
    verify(
      presence,
      async c => c,
      h.signal,
      clock
    )
  );

  await assert.rejects(() =>
    verifyTavernPresenceFrame(
      h.frame,
      async c => c,
      h.signal,
      clock
    )
  );

  await assert.rejects(() =>
    verify(
      encode(h.bytes, h.join),
      async c => c,
      h.signal,
      clock
    )
  );
});

test('Conversation rejects expiration during ownership lookup', async t => {
  const h = await participant(t);
  let time = now;

  await assert.rejects(() =>
    verify(
      h.frame,
      async c => {
        time = now + 60000;
        return c;
      },
      h.signal,
      () => time
    )
  );
});

test('Conversation rejects cancellation during ownership lookup', async t => {
  const h = await participant(t);
  const controller = new AbortController();

  await assert.rejects(() =>
    verify(
      h.frame,
      async c => {
        controller.abort();
        return c;
      },
      controller.signal,
      clock
    )
  );
});

test('Conversation enforces canonical encoding and transport bounds', async t => {
  const h = await participant(t);

  for (const invalid of [
    new Uint8Array(),
    new Uint8Array(16385),
    new Uint8Array([255, 254]),
    encoder.encode('{}'),
    encoder.encode('null'),
    encoder.encode(' ' + decoder.decode(h.frame))
  ]) {
    assert.throws(() => decode(invalid));
  }

  const parsed = decode(h.frame);

  assert.deepEqual(parsed.credentialBytes, h.bytes);
  assert.deepEqual(parsed.statementBytes, h.statement);
});
