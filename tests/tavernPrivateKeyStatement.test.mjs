import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/auth/identity.ts';
      export * from './src/tavern/privateKeys.ts';
      export * from './src/tavern/privateKeyStatement.ts';
      export * from './src/tavern/privateKeyRegistry.ts';
      export * from './src/tavern/privateKeyFrame.ts';
      export * from './src/tavern/privateCipher.ts';
      export * from './src/tavern/privateMessageStatement.ts';
      export * from './src/tavern/privateMessageFrame.ts';
      export * from './src/tavern/privateInbox.ts';
      export * from './src/tavern/receiver.ts';
      export * from './src/tavern/presenceFrame.ts';
      export * from './src/tavern/credential.ts';
      export * from './src/tavern/authorization.ts';
      export * from './src/tavern/conversationStatement.ts';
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
  createPrivateSessionKeys,
  createPrivateKeyRegistry,
  createPrivateCipher,
  createPrivateInbox,
  createTavernReceiver,
  encodeTavernPresenceFrame,
  signPrivateMessageStatement,
  verifyPrivateMessageStatement,
  verifyAuthenticatedPrivateMessage,
  isAuthenticatedPrivateMessage,
  encodeTavernPrivateMessageFrame,
  verifyTavernPrivateMessageFrame,
  encodeTavernPrivateKeyFrame,
  verifyTavernPrivateKeyFrame,
  encodeTavernCredential,
  verifyTavernCredential,
  createTavernAuthorization,
  signPrivateKeyStatement,
  verifyPrivateKeyStatement,
  verifyAuthenticatedPrivateKey,
  isAuthenticatedPrivateKeyStatement,
  verifyConversationStatement
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;

async function participant(t, fid = '21024') {
  const controller = new AbortController();
  const signal = controller.signal;

  const signing = await createSessionKey();
  const encryption = await createPrivateSessionKeys(
    signal
  );

  const bytes = encodeTavernCredential({
    network: 'hypersnap',
    fid,
    publicKey: signing.publicKey,
    joinId: signing.challenge,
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

  let time = now;

  const auth = createTavernAuthorization(
    credential,
    signing.privateKey,
    bytes,
    {
      signal,
      clock: () => time,
      isCurrent: () => !signal.aborted
    }
  );

  t.after(() => {
    controller.abort();
    auth.dispose();
    encryption.dispose();
  });

  return {
    auth,
    signing,
    encryption,
    credential,
    controller,
    signal,
    setTime: value => { time = value; },

    statement: {
      network: credential.network,
      fid,
      publicKey: credential.publicKey,
      joinId: credential.joinId,
      credentialDigest: credential.credentialDigest,
      encryptionPublicKey: encryption.publicKey,
      issuedAt: now,
      expiresAt: now + 60000
    }
  };
}

test('Signed encryption key binds to verified credential', async t => {
  const a = await participant(t);

  await a.auth.signPresence('join');

  const payload = await a.auth.signPrivateKey(
    a.encryption.publicKey
  );

  const result = await verifyAuthenticatedPrivateKey(
    payload,
    a.credential,
    a.signal,
    () => now
  );

  assert.equal(
    result.statement.encryptionPublicKey,
    a.encryption.publicKey
  );

  assert.equal(
    isAuthenticatedPrivateKeyStatement(result),
    true
  );

  assert.equal(
    isAuthenticatedPrivateKeyStatement({...result}),
    false
  );
});

test('Key announcements require an authorized join', async t => {
  const a = await participant(t);

  await assert.rejects(() =>
    a.auth.signPrivateKey(a.encryption.publicKey)
  );

  assert.equal(a.auth.isActive(), true);
});

test('Key refresh cannot substitute another encryption key', async t => {
  const a = await participant(t);
  const b = await participant(t, '21025');

  await a.auth.signPresence('join');

  await a.auth.signPrivateKey(a.encryption.publicKey);

  a.setTime(now + 20000);

  const refreshed = await a.auth.signPrivateKey(
    a.encryption.publicKey
  );

  const result = await verifyPrivateKeyStatement(
    refreshed,
    now + 20000
  );

  assert.equal(result.issuedAt, now + 20000);

  await assert.rejects(() =>
    a.auth.signPrivateKey(b.encryption.publicKey)
  );

  assert.equal(a.auth.isActive(), true);
});

test('Signing and encryption key reuse is rejected', async t => {
  const a = await participant(t);

  await a.auth.signPresence('join');

  await assert.rejects(() =>
    a.auth.signPrivateKey(a.signing.publicKey)
  );
});

test('Foreign credentials cannot authenticate announcements', async t => {
  const a = await participant(t);
  const b = await participant(t, '21025');

  const payload = await signPrivateKeyStatement(
    a.statement,
    a.signing.privateKey,
    now
  );

  await assert.rejects(() =>
    verifyAuthenticatedPrivateKey(
      payload,
      b.credential,
      b.signal,
      () => now
    )
  );

  await assert.rejects(() =>
    verifyAuthenticatedPrivateKey(
      payload,
      {...a.credential},
      a.signal,
      () => now
    )
  );
});

test('Modified encryption key invalidates the signature', async t => {
  const a = await participant(t);
  const b = await participant(t, '21025');

  const payload = await signPrivateKeyStatement(
    a.statement,
    a.signing.privateKey,
    now
  );

  const fields = JSON.parse(
    new TextDecoder().decode(payload)
  );

  fields[9] = b.encryption.publicKey;

  await assert.rejects(() =>
    verifyPrivateKeyStatement(
      new TextEncoder().encode(
        JSON.stringify(fields)
      ),
      now
    )
  );
});

test('Signed claims cannot escape credential identity binding', async t => {
  const a = await participant(t);

  for (const change of [
    { network: 'farcaster' },
    { fid: '42' },
    { joinId: 'aa'.repeat(32) },
    { credentialDigest: 'bb'.repeat(32) },
    {
      issuedAt: now - 1,
      expiresAt: now + 59999
    }
  ]) {
    const payload = await signPrivateKeyStatement(
      {...a.statement, ...change},
      a.signing.privateKey,
      now
    );

    await assert.rejects(() =>
      verifyAuthenticatedPrivateKey(
        payload,
        a.credential,
        a.signal,
        () => now
      )
    );
  }
});

test('Announcements cannot outlive their credential', async t => {
  const a = await participant(t);

  await a.auth.signPresence('join');

  a.setTime(now + 170000);

  const payload = await a.auth.signPrivateKey(
    a.encryption.publicKey
  );

  const result = await verifyPrivateKeyStatement(
    payload,
    now + 170000
  );

  assert.equal(
    result.expiresAt,
    a.credential.expiresAt
  );

  await assert.rejects(() =>
    verifyPrivateKeyStatement(
      payload,
      a.credential.expiresAt
    )
  );
});

test('Key announcements cannot become public conversations', async t => {
  const a = await participant(t);

  await a.auth.signPresence('join');

  const announcement = await a.auth.signPrivateKey(
    a.encryption.publicKey
  );

  const conversation = await a.auth.signConversation(
    'Public conversation'
  );

  await assert.rejects(() =>
    verifyConversationStatement(announcement, now)
  );

  await assert.rejects(() =>
    verifyPrivateKeyStatement(conversation, now)
  );
});

test('Disposed authorization cannot announce encryption keys', async t => {
  const a = await participant(t);

  await a.auth.signPresence('join');

  a.auth.dispose();

  await assert.rejects(() =>
    a.auth.signPrivateKey(a.encryption.publicKey)
  );
});

test('Invalid encryption points and malformed encodings fail', async t => {
  const a = await participant(t);

  await assert.rejects(() =>
    signPrivateKeyStatement({
      ...a.statement,
      encryptionPublicKey: '04' + '00'.repeat(64)
    }, a.signing.privateKey, now)
  );

  const payload = await signPrivateKeyStatement(
    a.statement,
    a.signing.privateKey,
    now
  );

  await assert.rejects(() =>
    verifyPrivateKeyStatement(
      new TextEncoder().encode(
        new TextDecoder().decode(payload) + ' '
      ),
      now
    )
  );
});

async function authenticatedAnnouncement(
  participant,
  changes = {},
  time = now
) {
  const payload = await signPrivateKeyStatement(
    {
      ...participant.statement,
      ...changes
    },
    participant.signing.privateKey,
    time
  );

  return verifyAuthenticatedPrivateKey(
    payload,
    participant.credential,
    participant.signal,
    () => time
  );
}

test('Peer registry rejects forged objects and replay', async t => {
  const a = await participant(t);

  const registry = createPrivateKeyRegistry({
    clock: () => now
  });

  const frame = await authenticatedAnnouncement(a);

  assert.equal(
    registry.apply({...frame}, now + 60000),
    'binding-mismatch'
  );

  assert.equal(
    registry.apply(frame, now + 60000),
    'accepted'
  );

  assert.equal(
    registry.apply(frame, now + 60000),
    'replay'
  );

  assert.equal(registry.getPeers().length, 1);

  registry.close();
});

test('Expired announcements preserve immutable key pins', async t => {
  const a = await participant(t);
  const b = await participant(t, '21025');

  let time = now;

  const registry = createPrivateKeyRegistry({
    clock: () => time
  });

  const original = await authenticatedAnnouncement(a);

  assert.equal(
    registry.apply(original, now + 60000),
    'accepted'
  );

  time += 60001;

  assert.deepEqual(registry.getPeers(), []);

  const changed = await authenticatedAnnouncement(a, {
    encryptionPublicKey: b.encryption.publicKey,
    issuedAt: time,
    expiresAt: time + 60000
  }, time);

  assert.equal(
    registry.apply(changed, time + 60000),
    'binding-mismatch'
  );

  const restored = await authenticatedAnnouncement(a, {
    issuedAt: time,
    expiresAt: time + 60000
  }, time);

  assert.equal(
    registry.apply(restored, time + 60000),
    'binding-mismatch'
  );

  assert.deepEqual(registry.getPeers(), []);

  registry.close();
});

test('Valid refresh preserves the original encryption key', async t => {
  const a = await participant(t);

  let time = now;

  const registry = createPrivateKeyRegistry({
    clock: () => time
  });

  const original = await authenticatedAnnouncement(a);

  assert.equal(
    registry.apply(original, now + 60000),
    'accepted'
  );

  time += 20000;

  const refreshed = await authenticatedAnnouncement(a, {
    issuedAt: time,
    expiresAt: time + 60000
  }, time);

  assert.equal(
    registry.apply(refreshed, time + 60000),
    'accepted'
  );

  assert.equal(
    registry.apply(original, time + 60000),
    'replay'
  );

  assert.equal(
    registry.getPeers()[0].issuedAt,
    time
  );

  registry.close();
});

test('Departure tombstones reject delayed announcements', async t => {
  const a = await participant(t);

  const registry = createPrivateKeyRegistry({
    clock: () => now
  });

  assert.equal(
    registry.depart(a.credential),
    'accepted'
  );

  const frame = await authenticatedAnnouncement(a);

  assert.equal(
    registry.apply(frame, now + 60000),
    'departed'
  );

  assert.deepEqual(registry.getPeers(), []);

  registry.close();
});

test('Capacity never evicts live credential pins', async t => {
  const a = await participant(t);
  const b = await participant(t, '21025');

  const registry = createPrivateKeyRegistry({
    clock: () => now,
    maxSessions: 1
  });

  assert.equal(
    registry.apply(
      await authenticatedAnnouncement(a),
      now + 60000
    ),
    'accepted'
  );

  assert.equal(
    registry.apply(
      await authenticatedAnnouncement(b),
      now + 60000
    ),
    'capacity'
  );

  assert.equal(
    registry.getPeers()[0].fid,
    a.credential.fid
  );

  registry.close();
});

test('Ownership expiry and clock rollback cannot revive peers', async t => {
  const a = await participant(t);

  let time = now;

  const registry = createPrivateKeyRegistry({
    clock: () => time
  });

  const frame = await authenticatedAnnouncement(a);

  assert.equal(
    registry.apply(frame, now + 1000),
    'accepted'
  );

  time += 1000;
  assert.deepEqual(registry.getPeers(), []);

  time = now;
  assert.deepEqual(registry.getPeers(), []);

  registry.close();

  assert.equal(
    registry.apply(frame, now + 60000),
    'closed'
  );
});

test('Key frame authenticates canonical credential and announcement', async t => {
  const a = await participant(t);

  await a.auth.signPresence('join');

  const statement = await a.auth.signPrivateKey(
    a.encryption.publicKey
  );

  const bytes = encodeTavernPrivateKeyFrame(
    a.auth.copyCredentialBytes(),
    statement
  );

  let calls = 0;

  const result = await verifyTavernPrivateKeyFrame(
    bytes,
    async credential => {
      calls++;
      return credential;
    },
    a.signal,
    () => now
  );

  assert.equal(calls, 1);
  assert.equal(
    result.statement.encryptionPublicKey,
    a.encryption.publicKey
  );

  assert.equal(
    isAuthenticatedPrivateKeyStatement(result),
    true
  );
});

test('Foreign credential envelopes fail before ownership lookup', async t => {
  const a = await participant(t);
  const b = await participant(t, '21025');

  await a.auth.signPresence('join');

  const statement = await a.auth.signPrivateKey(
    a.encryption.publicKey
  );

  const bytes = encodeTavernPrivateKeyFrame(
    b.auth.copyCredentialBytes(),
    statement
  );

  let calls = 0;

  await assert.rejects(() =>
    verifyTavernPrivateKeyFrame(
      bytes,
      async credential => {
        calls++;
        return credential;
      },
      a.signal,
      () => now
    )
  );

  assert.equal(calls, 0);
});

test('Key envelopes reject tampering and noncanonical encoding', async t => {
  const a = await participant(t);

  await a.auth.signPresence('join');

  const statement = await a.auth.signPrivateKey(
    a.encryption.publicKey
  );

  const bytes = encodeTavernPrivateKeyFrame(
    a.auth.copyCredentialBytes(),
    statement
  );

  const text = new TextDecoder().decode(bytes);

  const altered = JSON.parse(text);

  altered[3][5] = '42';

  let calls = 0;

  for (const payload of [
    text + ' ',
    JSON.stringify(altered),
    JSON.stringify(['foreign-domain', 1, [], []])
  ]) {
    await assert.rejects(() =>
      verifyTavernPrivateKeyFrame(
        new TextEncoder().encode(payload),
        async credential => {
          calls++;
          return credential;
        },
        a.signal,
        () => now
      )
    );
  }

  assert.equal(calls, 0);
});

function privateBinding(p) {
  return Object.freeze({
    network: p.credential.network,
    fid: p.credential.fid,
    joinId: p.credential.joinId,
    credentialDigest:
      p.credential.credentialDigest,
    encryptionPublicKey:
      p.encryption.publicKey
  });
}

async function privatePair(t) {
  const a = await participant(t);
  const b = await participant(t, '21025');

  for (const p of [a, b]) {
    await p.auth.signPresence('join');

    await p.auth.signPrivateKey(
      p.encryption.publicKey
    );

    p.cipher = createPrivateCipher(
      p.encryption,
      p.signal,
      () => now
    );
  }

  const message = await a.cipher.encrypt({
    sender: privateBinding(a),
    recipient: privateBinding(b),
    sequence: 0,
    issuedAt: now,
    expiresAt: now + 60000
  }, 'Private test conversation');

  return { a, b, message };
}

test('Signed private envelope authenticates and decrypts', async t => {
  const { a, b, message } =
    await privatePair(t);

  const statement =
    await a.auth.signPrivateMessage(message);

  const frame =
    encodeTavernPrivateMessageFrame(
      a.auth.copyCredentialBytes(),
      statement
    );

  let calls = 0;

  const result =
    await verifyTavernPrivateMessageFrame(
      frame,
      async c => {
        calls++;
        return c;
      },
      b.signal,
      () => now
    );

  assert.equal(calls, 1);

  assert.equal(
    isAuthenticatedPrivateMessage(result),
    true
  );

  assert.equal(
    isAuthenticatedPrivateMessage({...result}),
    false
  );

  assert.equal(
    await b.cipher.decrypt(result.statement),
    'Private test conversation'
  );

  assert.equal(
    new TextDecoder().decode(frame)
      .includes('Private test conversation'),
    false
  );
});

test('Private signing cannot reuse a sequence', async t => {
  const { a, message } = await privatePair(t);

  await a.auth.signPrivateMessage(message);

  await assert.rejects(() =>
    a.auth.signPrivateMessage(message)
  );

  assert.equal(a.auth.isActive(), true);
});

test('Private signing rejects substituted sender bindings', async t => {
  const { a, b, message } =
    await privatePair(t);

  for (const sender of [
    {...message.sender, fid: '42'},
    {...message.sender, network: 'farcaster'},
    {...message.sender, joinId: 'aa'.repeat(32)},
    {
      ...message.sender,
      credentialDigest: 'bb'.repeat(32)
    },
    {
      ...message.sender,
      encryptionPublicKey: b.encryption.publicKey
    }
  ]) {
    await assert.rejects(() =>
      a.auth.signPrivateMessage({
        ...message,
        sender
      })
    );

    assert.equal(a.auth.isActive(), true);
  }

  assert.notEqual(
    await a.auth.signPrivateMessage(message),
    null
  );
});

test('Private signing requires a key announcement', async t => {
  const a = await participant(t);
  const b = await participant(t, '21025');

  await a.auth.signPresence('join');

  const cipher = createPrivateCipher(
    a.encryption,
    a.signal,
    () => now
  );

  const message = await cipher.encrypt({
    sender: privateBinding(a),
    recipient: privateBinding(b),
    sequence: 0,
    issuedAt: now,
    expiresAt: now + 60000
  }, 'Private test');

  await assert.rejects(() =>
    a.auth.signPrivateMessage(message)
  );

  assert.equal(a.auth.isActive(), true);
});

test('Private envelope tampering fails before ownership verification', async t => {
  const { a, b, message } =
    await privatePair(t);

  const statement =
    await a.auth.signPrivateMessage(message);

  const frame =
    encodeTavernPrivateMessageFrame(
      a.auth.copyCredentialBytes(),
      statement
    );

  let calls = 0;

  for (const mutate of [
    value => { value[3][4][1] = '42'; },
    value => { value[3][5][1] = '42'; },
    value => { value[3][7] = 1; },
    value => {
      const ciphertext = value[3][10];

      value[3][10] =
        (ciphertext[0] === '0' ? '1' : '0') +
        ciphertext.slice(1);
    }
  ]) {
    const value = JSON.parse(
      new TextDecoder().decode(frame)
    );

    mutate(value);

    await assert.rejects(() =>
      verifyTavernPrivateMessageFrame(
        new TextEncoder().encode(
          JSON.stringify(value)
        ),
        async c => {
          calls++;
          return c;
        },
        b.signal,
        () => now
      )
    );
  }

  assert.equal(calls, 0);
});

test('Foreign credentials cannot authenticate signed ciphertext', async t => {
  const { a, b, message } =
    await privatePair(t);

  const statement =
    await a.auth.signPrivateMessage(message);

  await assert.rejects(() =>
    verifyAuthenticatedPrivateMessage(
      statement,
      b.credential,
      b.signal,
      () => now
    )
  );

  const frame =
    encodeTavernPrivateMessageFrame(
      b.auth.copyCredentialBytes(),
      statement
    );

  let calls = 0;

  await assert.rejects(() =>
    verifyTavernPrivateMessageFrame(
      frame,
      async c => {
        calls++;
        return c;
      },
      b.signal,
      () => now
    )
  );

  assert.equal(calls, 0);
});

test('Private ciphertext cannot be interpreted as a public message', async t => {
  const { a, message } = await privatePair(t);

  const statement =
    await a.auth.signPrivateMessage(message);

  const publicMessage =
    await a.auth.signConversation(
      'Public message'
    );

  await assert.rejects(() =>
    verifyConversationStatement(
      statement,
      now
    )
  );

  await assert.rejects(() =>
    verifyPrivateMessageStatement(
      publicMessage,
      now
    )
  );
});

test('Private signatures do not override credential expiry', async t => {
  const { a, message } = await privatePair(t);

  const statement =
    await signPrivateMessageStatement({
      ...message,
      publicKey: a.credential.publicKey,
      issuedAt: a.credential.expiresAt - 1,
      expiresAt: a.credential.expiresAt + 1000
    }, a.signing.privateKey,
    a.credential.expiresAt - 1);

  await assert.rejects(() =>
    verifyAuthenticatedPrivateMessage(
      statement,
      a.credential,
      a.signal,
      () => a.credential.expiresAt - 1
    )
  );
});

async function verifiedPrivate(a, message) {
  const payload =
    await a.auth.signPrivateMessage(message);

  return verifyAuthenticatedPrivateMessage(
    payload,
    a.credential,
    a.signal,
    () => now
  );
}

async function additionalPrivate(a, b, sequence) {
  const encrypted = await a.cipher.encrypt({
    sender: privateBinding(a),
    recipient: privateBinding(b),
    sequence,
    issuedAt: now,
    expiresAt: now + 60000
  }, `Private message ${sequence}`);

  return verifiedPrivate(a, encrypted);
}

function privateInbox(b, overrides = {}) {
  return createPrivateInbox({
    own: privateBinding(b),
    cipher: b.cipher,
    signal: b.signal,
    clock: () => now,
    isCurrent: () => true,
    isPeerActive: () => true,
    ...overrides
  });
}

test('Private inbox accepts authenticated ciphertext once', async t => {
  const { a, b, message } =
    await privatePair(t);

  const frame = await verifiedPrivate(a, message);

  const inbox = privateInbox(b);

  assert.equal(
    await inbox.receive({...frame}, now + 60000),
    'binding-mismatch'
  );

  assert.equal(
    await inbox.receive(frame, now + 60000),
    'accepted'
  );

  assert.equal(
    await inbox.receive(frame, now + 60000),
    'replay'
  );

  assert.equal(inbox.getMessages().length, 1);

  assert.equal(
    inbox.getMessages()[0].text,
    'Private test conversation'
  );

  assert.equal(
    Object.isFrozen(inbox.getMessages()),
    true
  );

  inbox.close();
});

test('Private inbox rejects an unrelated recipient before decryption', async t => {
  const { a, message } = await privatePair(t);
  const c = await participant(t, '21026');

  const frame = await verifiedPrivate(a, message);

  let decryptions = 0;

  const inbox = privateInbox(c, {
    cipher: {
      async decrypt() {
        decryptions++;
        return 'Unexpected';
      }
    }
  });

  assert.equal(
    await inbox.receive(frame, now + 60000),
    'binding-mismatch'
  );

  assert.equal(decryptions, 0);
  assert.deepEqual(inbox.getMessages(), []);

  inbox.close();
});

test('Recipient matching includes the exact credential and join', async t => {
  const { a, b, message } =
    await privatePair(t);

  const frame = await verifiedPrivate(a, message);

  for (const changed of [
    { network: 'farcaster' },
    { fid: '42' },
    { joinId: 'aa'.repeat(32) },
    { credentialDigest: 'bb'.repeat(32) },
    { encryptionPublicKey: a.encryption.publicKey }
  ]) {
    const inbox = privateInbox(b, {
      own: {
        ...privateBinding(b),
        ...changed
      }
    });

    assert.equal(
      await inbox.receive(frame, now + 60000),
      'binding-mismatch'
    );

    inbox.close();
  }
});

test('History eviction never removes replay protection', async t => {
  const { a, b, message } =
    await privatePair(t);

  const first = await verifiedPrivate(a, message);

  const second = await additionalPrivate(a, b, 1);
  const third = await additionalPrivate(a, b, 2);

  const inbox = privateInbox(b, {
    maxHistory: 2
  });

  for (const frame of [first, second, third]) {
    assert.equal(
      await inbox.receive(frame, now + 60000),
      'accepted'
    );
  }

  assert.deepEqual(
    inbox.getMessages().map(m => m.sequence),
    [1, 2]
  );

  assert.equal(
    await inbox.receive(first, now + 60000),
    'replay'
  );

  inbox.close();
});

test('Replay window accepts bounded out-of-order delivery', async t => {
  const { a, b, message } =
    await privatePair(t);

  const first = await verifiedPrivate(a, message);
  const middle = await additionalPrivate(a, b, 37);
  const latest = await additionalPrivate(a, b, 100);

  const inbox = privateInbox(b);

  assert.equal(
    await inbox.receive(latest, now + 60000),
    'accepted'
  );

  assert.equal(
    await inbox.receive(middle, now + 60000),
    'accepted'
  );

  assert.equal(
    await inbox.receive(first, now + 60000),
    'replay'
  );

  assert.equal(
    await inbox.receive(middle, now + 60000),
    'replay'
  );

  inbox.close();
});

test('Failed decryption does not commit replay state', async t => {
  const { a, b, message } =
    await privatePair(t);

  const frame = await verifiedPrivate(a, message);

  let fail = true;

  const inbox = privateInbox(b, {
    cipher: {
      async decrypt(statement) {
        if (fail) throw Error('Invalid ciphertext');

        return b.cipher.decrypt(statement);
      }
    }
  });

  assert.equal(
    await inbox.receive(frame, now + 60000),
    'invalid'
  );

  fail = false;

  assert.equal(
    await inbox.receive(frame, now + 60000),
    'accepted'
  );

  inbox.close();
});

test('Departure during decryption prevents history admission', async t => {
  const { a, b, message } =
    await privatePair(t);

  const frame = await verifiedPrivate(a, message);

  let active = true;

  const inbox = privateInbox(b, {
    isPeerActive: () => active,

    cipher: {
      async decrypt(statement) {
        const text =
          await b.cipher.decrypt(statement);

        active = false;

        return text;
      }
    }
  });

  assert.equal(
    await inbox.receive(frame, now + 60000),
    'binding-mismatch'
  );

  assert.deepEqual(inbox.getMessages(), []);

  inbox.close();
});

test('Ownership expiration during decryption prevents admission', async t => {
  const { a, b, message } =
    await privatePair(t);

  const frame = await verifiedPrivate(a, message);

  let time = now;

  const inbox = privateInbox(b, {
    clock: () => time,

    cipher: {
      async decrypt(statement) {
        const text =
          await b.cipher.decrypt(statement);

        time += 1000;

        return text;
      }
    }
  });

  assert.equal(
    await inbox.receive(frame, now + 1000),
    'expired'
  );

  assert.deepEqual(inbox.getMessages(), []);

  // Rollback cannot restore expired freshness.
  time = now;

  assert.equal(
    await inbox.receive(frame, now + 1000),
    'expired'
  );

  inbox.close();
});

test('Concurrent private decryption is bounded', async t => {
  const { a, b, message } =
    await privatePair(t);

  const frame = await verifiedPrivate(a, message);

  let release;

  const gate = new Promise(resolve => {
    release = resolve;
  });

  const inbox = privateInbox(b, {
    cipher: {
      async decrypt(statement) {
        await gate;

        return b.cipher.decrypt(statement);
      }
    }
  });

  const pending = inbox.receive(
    frame, now + 60000
  );

  try {
    assert.equal(
      await inbox.receive(frame, now + 60000),
      'busy'
    );
  } finally {
    release();
  }

  assert.equal(await pending, 'accepted');

  assert.equal(
    await inbox.receive(frame, now + 60000),
    'replay'
  );

  inbox.close();
});

test('Closing an inbox discards in-flight plaintext', async t => {
  const { a, b, message } =
    await privatePair(t);

  const frame = await verifiedPrivate(a, message);

  let inbox;

  inbox = privateInbox(b, {
    cipher: {
      async decrypt(statement) {
        const text =
          await b.cipher.decrypt(statement);

        inbox.close();

        return text;
      }
    }
  });

  assert.equal(
    await inbox.receive(frame, now + 60000),
    'closed'
  );

  assert.deepEqual(inbox.getMessages(), []);
});

test('Private replay capacity never evicts live sessions', async t => {
  const { a, b, message } =
    await privatePair(t);

  const c = await participant(t, '21026');

  await c.auth.signPresence('join');

  await c.auth.signPrivateKey(
    c.encryption.publicKey
  );

  c.cipher = createPrivateCipher(
    c.encryption,
    c.signal,
    () => now
  );

  const first = await verifiedPrivate(a, message);
  const foreign = await additionalPrivate(c, b, 0);

  const inbox = privateInbox(b, {
    maxSessions: 1
  });

  assert.equal(
    await inbox.receive(first, now + 60000),
    'accepted'
  );

  assert.equal(
    await inbox.receive(foreign, now + 60000),
    'capacity'
  );

  assert.equal(
    await inbox.receive(first, now + 60000),
    'replay'
  );

  inbox.close();
});

test('Aborted private inbox clears accepted history', async t => {
  const { a, b, message } =
    await privatePair(t);

  const frame = await verifiedPrivate(a, message);

  const inbox = privateInbox(b);

  assert.equal(
    await inbox.receive(frame, now + 60000),
    'accepted'
  );

  b.controller.abort();

  assert.deepEqual(inbox.getMessages(), []);

  assert.equal(
    await inbox.receive(frame, now + 60000),
    'closed'
  );
});

function privateReceiver(b, overrides = {}) {
  let ownershipLookups = 0;

  const verify = async credential => {
    ownershipLookups++;
    return credential;
  };

  const receiver = createTavernReceiver({
    clock: () => now,
    hypersnap: verify,
    farcaster: verify,

    privateSession: {
      own: privateBinding(b),
      cipher: b.cipher,
      isCurrent: () => !b.signal.aborted
    },

    ...overrides
  });

  return {
    receiver,
    lookups: () => ownershipLookups
  };
}

async function announce(p) {
  const statement = await p.auth.signPrivateKey(
    p.encryption.publicKey
  );

  return encodeTavernPrivateKeyFrame(
    p.auth.copyCredentialBytes(),
    statement
  );
}

async function presence(p, kind) {
  const credential = p.auth.copyCredentialBytes();

  return encodeTavernPresenceFrame(
    credential,
    await p.auth.signPresence(kind)
  );
}

async function privateWire(p, message) {
  const statement =
    await p.auth.signPrivateMessage(message);

  return encodeTavernPrivateMessageFrame(
    p.auth.copyCredentialBytes(),
    statement
  );
}

test('Receiver requires authenticated presence before key admission', async t => {
  const { a, b } = await privatePair(t);

  const { receiver } = privateReceiver(b);

  t.after(() => receiver.close());

  const key = await announce(a);

  assert.equal(
    await receiver.receive(key),
    'binding-mismatch'
  );

  assert.deepEqual(receiver.getPrivatePeers(), []);

  assert.equal(
    await receiver.receive(
      await presence(a, 'heartbeat')
    ),
    'accepted'
  );

  assert.equal(
    await receiver.receive(key),
    'accepted'
  );

  assert.equal(
    receiver.getPrivatePeers().length,
    1
  );
});

test('Receiver admits private ciphertext only after verified key pinning', async t => {
  const { a, b, message } =
    await privatePair(t);

  const { receiver } = privateReceiver(b);

  t.after(() => receiver.close());

  const frame = await privateWire(a, message);

  assert.equal(
    await receiver.receive(
      await presence(a, 'heartbeat')
    ),
    'accepted'
  );

  assert.equal(
    await receiver.receive(frame),
    'binding-mismatch'
  );

  assert.equal(
    await receiver.receive(await announce(a)),
    'accepted'
  );

  assert.equal(
    await receiver.receive(frame),
    'accepted'
  );

  assert.equal(
    await receiver.receive(frame),
    'replay'
  );

  assert.equal(
    receiver.getPrivateMessages()[0].text,
    'Private test conversation'
  );

  assert.deepEqual(receiver.getMessages(), []);
});

test('Third-party receiver performs no ownership lookup or decryption', async t => {
  const { a, message } = await privatePair(t);

  const c = await participant(t, '21026');

  let decryptions = 0;

  const { receiver, lookups } =
    privateReceiver(c, {
      privateSession: {
        own: privateBinding(c),
        isCurrent: () => true,
        cipher: {
          async decrypt() {
            decryptions++;
            return 'Unexpected';
          }
        }
      }
    });

  t.after(() => receiver.close());

  const frame = await privateWire(a, message);

  assert.equal(
    await receiver.receive(frame),
    'binding-mismatch'
  );

  assert.equal(lookups(), 0);
  assert.equal(decryptions, 0);

  assert.deepEqual(
    receiver.getPrivateMessages(),
    []
  );
});

test('Accepted departure immediately invalidates private eligibility', async t => {
  const { a, b, message } =
    await privatePair(t);

  const { receiver } = privateReceiver(b);

  t.after(() => receiver.close());

  const frame = await privateWire(a, message);
  const key = await announce(a);

  assert.equal(
    await receiver.receive(
      await presence(a, 'heartbeat')
    ),
    'accepted'
  );

  assert.equal(
    await receiver.receive(key),
    'accepted'
  );

  assert.equal(
    await receiver.receive(
      await presence(a, 'leave')
    ),
    'accepted'
  );

  assert.deepEqual(
    receiver.getPrivatePeers(),
    []
  );

  assert.equal(
    await receiver.receive(frame),
    'binding-mismatch'
  );

  assert.equal(
    await receiver.receive(key),
    'binding-mismatch'
  );
});

test('Same-account different-session presence does not authorize a key', async t => {
  const { a, b } = await privatePair(t);

  const alternate = await participant(
    t, a.credential.fid
  );

  await alternate.auth.signPresence('join');

  const { receiver } = privateReceiver(b);

  t.after(() => receiver.close());

  assert.equal(
    await receiver.receive(
      await presence(alternate, 'heartbeat')
    ),
    'accepted'
  );

  assert.equal(
    await receiver.receive(await announce(a)),
    'binding-mismatch'
  );

  assert.deepEqual(
    receiver.getPrivatePeers(),
    []
  );
});

test('Closing receiver clears private keys and plaintext history', async t => {
  const { a, b, message } =
    await privatePair(t);

  const { receiver } = privateReceiver(b);

  assert.equal(
    await receiver.receive(
      await presence(a, 'heartbeat')
    ),
    'accepted'
  );

  assert.equal(
    await receiver.receive(await announce(a)),
    'accepted'
  );

  assert.equal(
    await receiver.receive(
      await privateWire(a, message)
    ),
    'accepted'
  );

  receiver.close();

  assert.deepEqual(
    receiver.getPrivatePeers(),
    []
  );

  assert.deepEqual(
    receiver.getPrivateMessages(),
    []
  );
});

test('Public-only receivers reject private protocol traffic', async t => {
  const { a, message } = await privatePair(t);

  let lookups = 0;

  const receiver = createTavernReceiver({
    clock: () => now,

    hypersnap: async c => {
      lookups++;
      return c;
    }
  });

  t.after(() => receiver.close());

  assert.equal(
    await receiver.receive(await announce(a)),
    'invalid'
  );

  assert.equal(
    await receiver.receive(
      await privateWire(a, message)
    ),
    'invalid'
  );

  assert.equal(lookups, 0);
});

test('Cancelled receive admission cannot commit decrypted plaintext', async t => {
  const { a, b, message } =
    await privatePair(t);

  const frame = await verifiedPrivate(a, message);

  const admission = new AbortController();

  const inbox = privateInbox(b, {
    cipher: {
      async decrypt(statement) {
        const text =
          await b.cipher.decrypt(statement);

        admission.abort();

        return text;
      }
    }
  });

  assert.equal(
    await inbox.receive(
      frame,
      now + 60000,
      admission.signal
    ),
    'expired'
  );

  assert.deepEqual(inbox.getMessages(), []);

  inbox.close();
});
