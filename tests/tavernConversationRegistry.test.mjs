import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/tavern/conversationRegistry.ts';
      export * from './src/tavern/conversationStatement.ts';
      export * from './src/tavern/conversationFrame.ts';
      export * from './src/tavern/authorization.ts';
      export * from './src/tavern/credential.ts';
      export * from './src/tavern/receiver.ts';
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
  verifyTavernCredential,
  signConversationStatement,
  encodeTavernConversationFrame,
  verifyTavernConversationFrame,
  createTavernConversationRegistry,
  createTavernReceiver
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;

async function participant(fid = '21024') {
  const key = await createSessionKey();
  const signal = new AbortController().signal;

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
    signal,
    () => now
  );

  async function payload(sequence, text = 'Message ' + sequence) {
    return encodeTavernConversationFrame(
      bytes,
      await signConversationStatement({
        network: credential.network,
        fid: credential.fid,
        publicKey: credential.publicKey,
        credentialDigest: credential.credentialDigest,
        joinId: credential.joinId,
        sequence,
        issuedAt: now,
        expiresAt: now + 60000,
        text
      }, key.privateKey, now)
    );
  }

  return {
    payload,

    async frame(sequence, text) {
      return verifyTavernConversationFrame(
        await payload(sequence, text),
        async c => c,
        signal,
        () => now
      );
    }
  };
}

test('Conversation rejects duplicate sequence numbers', async () => {
  const a = await participant();
  const registry = createTavernConversationRegistry({
    clock: () => now
  });

  const frame = await a.frame(0);

  assert.equal(registry.apply(frame), 'accepted');
  assert.equal(registry.apply(frame), 'replay');
  assert.equal(
    registry.apply(await a.frame(0, 'Different text')),
    'replay'
  );

  assert.equal(registry.getMessages().length, 1);
});

test('Conversation accepts bounded out-of-order delivery', async () => {
  const a = await participant();
  const registry = createTavernConversationRegistry({
    clock: () => now
  });

  for (const sequence of [100, 98, 99, 37]) {
    assert.equal(
      registry.apply(await a.frame(sequence)),
      'accepted'
    );
  }

  for (const sequence of [98, 37, 36, 0]) {
    assert.equal(
      registry.apply(await a.frame(sequence)),
      'replay'
    );
  }
});

test('History eviction does not remove replay protection', async () => {
  const a = await participant();
  const registry = createTavernConversationRegistry({
    clock: () => now,
    maxHistory: 2
  });

  const first = await a.frame(0);

  assert.equal(registry.apply(first), 'accepted');
  assert.equal(registry.apply(await a.frame(1)), 'accepted');
  assert.equal(registry.apply(await a.frame(2)), 'accepted');

  assert.deepEqual(
    registry.getMessages().map(m => m.sequence),
    [1, 2]
  );

  assert.equal(registry.apply(first), 'replay');
  assert.equal(Object.isFrozen(registry.getMessages()), true);
  assert.equal(Object.isFrozen(registry.getMessages()[0]), true);
});

test('Independent sessions have independent replay state', async () => {
  const a = await participant();
  const b = await participant();
  const registry = createTavernConversationRegistry({
    clock: () => now
  });

  assert.equal(registry.apply(await a.frame(0)), 'accepted');
  assert.equal(registry.apply(await b.frame(0)), 'accepted');

  assert.notEqual(
    registry.getMessages()[0].id,
    registry.getMessages()[1].id
  );
});

test('Capacity never evicts live replay protection', async () => {
  const a = await participant();
  const b = await participant('21025');

  const registry = createTavernConversationRegistry({
    clock: () => now,
    maxSessions: 1
  });

  const first = await a.frame(0);

  assert.equal(registry.apply(first), 'accepted');
  assert.equal(registry.apply(await b.frame(0)), 'capacity');
  assert.equal(registry.apply(first), 'replay');
});

test('Registry rejects unbranded authenticated frames', async () => {
  const a = await participant();
  const registry = createTavernConversationRegistry({
    clock: () => now
  });

  assert.equal(
    registry.apply({ ...await a.frame(0) }),
    'binding-mismatch'
  );
});

test('Expiration and clock rollback cannot resurrect messages', async () => {
  const a = await participant();
  let time = now;

  const registry = createTavernConversationRegistry({
    clock: () => time
  });

  const frame = await a.frame(0);

  time = now + 60000;
  assert.equal(registry.apply(frame), 'expired');

  time = now;
  assert.equal(registry.apply(frame), 'expired');
});

test('Closed registry discards history and rejects further input', async () => {
  const a = await participant();
  const registry = createTavernConversationRegistry({
    clock: () => now
  });

  const frame = await a.frame(0);

  registry.apply(frame);
  registry.close();

  assert.deepEqual(registry.getMessages(), []);
  assert.equal(registry.apply(frame), 'closed');
});

test('Receiver verifies conversations and shares ownership cache', async () => {
  const a = await participant();
  let lookups = 0;

  const receiver = createTavernReceiver({
    clock: () => now,
    hypersnap: async c => {
      lookups++;
      return c;
    }
  });

  try {
    const first = await a.payload(0);

    assert.equal(await receiver.receive(first), 'accepted');

    assert.equal(
      await receiver.receive(await a.payload(1)),
      'accepted'
    );

    assert.equal(await receiver.receive(first), 'replay');
    assert.equal(lookups, 1);
    assert.equal(receiver.getMessages().length, 2);
    assert.deepEqual(receiver.getPlayers(), []);
  } finally {
    receiver.close();
  }

  assert.deepEqual(receiver.getMessages(), []);
});

test('Receiver rejects conversations without verified ownership', async () => {
  const a = await participant();

  const receiver = createTavernReceiver({
    clock: () => now,
    hypersnap: async () => {
      throw Error('Ownership rejected');
    }
  });

  try {
    assert.equal(
      await receiver.receive(await a.payload(0)),
      'invalid'
    );

    assert.deepEqual(receiver.getMessages(), []);
  } finally {
    receiver.close();
  }
});
