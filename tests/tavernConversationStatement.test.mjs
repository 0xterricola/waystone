import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/tavern/conversationStatement.ts';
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
  signConversationStatement: sign,
  verifyConversationStatement: verify,
  validateConversationText,
  signPresenceStatement,
  verifyPresenceStatement
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function fixture() {
  const key = await createSessionKey();

  const statement = {
    network: 'hypersnap',
    fid: '21024',
    publicKey: key.publicKey,
    credentialDigest: 'ab'.repeat(32),
    joinId: key.challenge,
    sequence: 0,
    issuedAt: now,
    expiresAt: now + 60000,
    text: 'Hello, travelers!'
  };

  const payload = await sign(
    statement, key.privateKey, now
  );

  return { key, statement, payload };
}

test('Conversation signature round-trip', async () => {
  const h = await fixture();
  const verified = await verify(h.payload, now);

  assert.deepEqual(verified, h.statement);
  assert.equal(Object.isFrozen(verified), true);
  assert.equal(h.key.privateKey.extractable, false);
});

test('Conversation rejects tampered signed fields', async () => {
  const h = await fixture();

  for (const [index, value] of [
    [2, 'https://example.com'],
    [3, '/other/1/topic/json'],
    [4, 'farcaster'],
    [5, '21025'],
    [7, 'cd'.repeat(32)],
    [8, 'ef'.repeat(32)],
    [9, 1],
    [10, now + 1],
    [11, now + 59000],
    [12, 'Modified message'],
    [13, '00'.repeat(64)]
  ]) {
    const frame = JSON.parse(decoder.decode(h.payload));
    frame[index] = value;

    await assert.rejects(() =>
      verify(
        encoder.encode(JSON.stringify(frame)),
        now
      )
    );
  }
});

test('Conversation rejects unrelated signing key', async () => {
  const h = await fixture();
  const foreign = await createSessionKey();

  const payload = await sign(
    h.statement, foreign.privateKey, now
  );

  await assert.rejects(() => verify(payload, now));
});

test('Conversation and presence domains are isolated', async () => {
  const h = await fixture();

  await assert.rejects(() =>
    verifyPresenceStatement(h.payload, now)
  );

  const { text, ...fields } = h.statement;

  const presence = await signPresenceStatement({
    ...fields,
    kind: 'join'
  }, h.key.privateKey, now);

  await assert.rejects(() => verify(presence, now));
});

test('Conversation rejects expiration and future issuance', async () => {
  const h = await fixture();

  await assert.rejects(() =>
    verify(h.payload, now + 60000)
  );

  await assert.rejects(() =>
    sign({
      ...h.statement,
      issuedAt: now + 5001,
      expiresAt: now + 60000
    }, h.key.privateKey, now)
  );

  await assert.rejects(() =>
    sign({
      ...h.statement,
      expiresAt: now + 60001
    }, h.key.privateKey, now)
  );
});

test('Conversation enforces UTF-8 limits and safe text', () => {
  for (const invalid of [
    null,
    42,
    '',
    '   ',
    'a'.repeat(1025),
    '🙂'.repeat(257),
    'hello\u0000',
    'hello\nworld',
    'hello\u202e',
    '\ud800'
  ]) {
    assert.throws(() =>
      validateConversationText(invalid)
    );
  }

  validateConversationText('a'.repeat(1024));
  validateConversationText('🙂'.repeat(256));
  validateConversationText('¡Hola, viajeros!');
  validateConversationText('你好，旅行者！');
});

test('Conversation rejects malformed or noncanonical encoding', async () => {
  const h = await fixture();

  for (const invalid of [
    new Uint8Array(),
    new Uint8Array([255, 254]),
    new Uint8Array(4097),
    encoder.encode(' ' + decoder.decode(h.payload)),
    encoder.encode('{}'),
    encoder.encode('null')
  ]) {
    await assert.rejects(() => verify(invalid, now));
  }
});

test('Conversation snapshots fields before asynchronous signing', async () => {
  const h = await fixture();
  const statement = { ...h.statement };

  const pending = sign(
    statement, h.key.privateKey, now
  );

  statement.text = 'Changed during signing';

  const verified = await verify(await pending, now);

  assert.equal(verified.text, h.statement.text);
});
