import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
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
  verifyAuthenticatedConversation,
  verifyAuthenticatedPresence
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text).toString('base64')
);

const now = 1800000000000;

async function fixture(t, fid = '21024') {
  const controller = new AbortController();
  const key = await createSessionKey();

  let time = now;
  let current = true;

  const clock = () => time;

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
      isCurrent: () => current,
      clock
    }
  );

  t.after(() => auth.dispose());

  return {
    auth,
    credential,
    controller,
    clock,
    setTime(value) { time = value; },
    invalidate() { current = false; },

    verify(payload) {
      return verifyAuthenticatedConversation(
        payload,
        credential,
        controller.signal,
        clock
      );
    }
  };
}

test('Conversation requires signed join', async t => {
  const h = await fixture(t);

  await assert.rejects(() =>
    h.auth.signConversation('Too early')
  );

  assert.equal(h.auth.isActive(), true);

  await h.auth.signPresence('join');

  const message = await h.verify(
    await h.auth.signConversation('Hello')
  );

  assert.equal(message.text, 'Hello');
  assert.equal(message.sequence, 0);
  assert.equal(message.fid, h.credential.fid);
  assert.equal(
    message.credentialDigest,
    h.credential.credentialDigest
  );
});

test('Conversation and presence sequencing are independent', async t => {
  const h = await fixture(t);

  await h.auth.signPresence('join');

  const first = await h.verify(
    await h.auth.signConversation('First')
  );

  const heartbeat = await verifyAuthenticatedPresence(
    await h.auth.signPresence('heartbeat'),
    h.credential,
    h.controller.signal,
    h.clock
  );

  const second = await h.verify(
    await h.auth.signConversation('Second')
  );

  assert.equal(first.sequence, 0);
  assert.equal(second.sequence, 1);
  assert.equal(heartbeat.sequence, 1);
});

test('Conversation rejects foreign or unverified credentials', async t => {
  const a = await fixture(t);
  const b = await fixture(t, '21025');

  await a.auth.signPresence('join');

  const payload = await a.auth.signConversation('Hello');

  await assert.rejects(() => b.verify(payload));

  await assert.rejects(() =>
    verifyAuthenticatedConversation(
      payload,
      { ...a.credential },
      a.controller.signal,
      a.clock
    )
  );
});

test('Invalid text does not consume sequence or authorization', async t => {
  const h = await fixture(t);

  await h.auth.signPresence('join');

  await assert.rejects(() =>
    h.auth.signConversation('')
  );

  await assert.rejects(() =>
    h.auth.signConversation('x'.repeat(1025))
  );

  assert.equal(h.auth.isActive(), true);

  const message = await h.verify(
    await h.auth.signConversation('Valid message')
  );

  assert.equal(message.sequence, 0);
});

test('Concurrent presence and conversation signing is rejected', async t => {
  const h = await fixture(t);

  await h.auth.signPresence('join');

  const pending = h.auth.signConversation('First');

  await assert.rejects(() =>
    h.auth.signPresence('heartbeat')
  );

  await assert.rejects(() =>
    h.auth.signConversation('Concurrent')
  );

  assert.equal((await h.verify(await pending)).sequence, 0);
});

test('Conversation cannot outlive credential expiration', async t => {
  const h = await fixture(t);

  await h.auth.signPresence('join');

  h.setTime(now + 170000);

  const message = await h.verify(
    await h.auth.signConversation('Final message')
  );

  assert.equal(message.expiresAt, now + 180000);

  h.setTime(now + 180000);

  await assert.rejects(() =>
    h.auth.signConversation('Expired')
  );

  assert.equal(h.auth.isActive(), false);
});

test('Conversation signing disabled after leave', async t => {
  const h = await fixture(t);

  await h.auth.signPresence('join');
  await h.auth.signPresence('leave');

  await assert.rejects(() =>
    h.auth.signConversation('After leaving')
  );

  assert.equal(h.auth.isActive(), false);
});

test('Conversation signing discarded on cancellation', async t => {
  const h = await fixture(t);

  await h.auth.signPresence('join');

  const pending = h.auth.signConversation('Cancelled');

  h.controller.abort();

  await assert.rejects(pending);

  assert.equal(h.auth.isActive(), false);
});

test('Conversation signing discarded on identity change', async t => {
  const h = await fixture(t);

  await h.auth.signPresence('join');

  const pending = h.auth.signConversation('Invalidated');

  h.invalidate();

  await assert.rejects(pending);

  assert.equal(h.auth.isActive(), false);
});
