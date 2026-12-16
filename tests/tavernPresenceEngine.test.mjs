import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/tavern/presenceEngine.ts';
      export * from './src/tavern/authorization.ts';
      export * from './src/tavern/credential.ts';
      export * from './src/tavern/presenceFrame.ts';
      export * from './src/tavern/conversationFrame.ts';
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
  createTavernPresenceEngine,
  encodeTavernCredential,
  verifyTavernCredential,
  verifyTavernPresenceFrame,
  verifyTavernConversationFrame,
  encodeTavernPresenceFrame
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;

async function harness(t) {
  let time = now;
  let current = true;
  let inbound;
  let connectionLost;
  let beforeSend;
  let beforeOpen;
  let delivery = 'accepted';
  let closes = 0;
  let opens = 0;

  const sent = [];
  const listeners = new Set();
  const controller = new AbortController();

  const clock = () => time;
  const ownership = async c => c;

  async function participant(
    fid = '21024',
    network = 'hypersnap'
  ) {
    const key = await createSessionKey();

    const bytes = encodeTavernCredential({
      network,
      fid,
      publicKey: key.publicKey,
      joinId: key.challenge,
      issuedAt: clock(),
      expiresAt: clock() + 180_000,
      proof: network === 'hypersnap'
        ? '0x' + 'ab'.repeat(20)
        : 'Synthetic SIWF',
      signature: '0x' + 'cd'.repeat(65)
    }, clock());

    const c = await verifyTavernCredential(
      bytes,
      ownership,
      controller.signal,
      clock
    );

    return createTavernAuthorization(
      c,
      key.privateKey,
      bytes,
      {
        signal: controller.signal,
        isCurrent: () => current,
        clock
      }
    );
  }

  const auth = await participant();

  const backend = {
    async open(signal, receive, lost) {
      opens++;

      if (beforeOpen) await beforeOpen();

      inbound = receive;
      connectionLost = lost;

      return {
        async send(payload, signal) {
          signal.throwIfAborted();

          sent.push(new Uint8Array(payload));

          if (beforeSend) await beforeSend();

          return delivery;
        },

        async close() {
          closes++;
        }
      };
    }
  };

  const engine = createTavernPresenceEngine({
    authorization: auth,
    backend,
    signal: controller.signal,
    isCurrent: () => current,
    clock,
    receiverOptions: {
      hypersnap: ownership,
      farcaster: ownership
    },
    schedulePulse: () => () => {},
    onChange() {
      for (const callback of listeners) {
        callback();
      }
    }
  });

  t.after(async () => {
    controller.abort();
    await engine.close();
  });

  async function inspect(index) {
    return (
      await verifyTavernPresenceFrame(
        sent[index],
        ownership,
        new AbortController().signal,
        clock
      )
    ).statement;
  }

  async function publish(remote, kind) {
    const bytes = remote.copyCredentialBytes();

    const payload = encodeTavernPresenceFrame(
      bytes,
      await remote.signPresence(kind)
    );

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        listeners.delete(done);
        reject(new Error('Roster update not observed'));
      }, 2000);

      function done() {
        clearTimeout(timer);
        listeners.delete(done);
        resolve();
      }

      listeners.add(done);
      inbound(payload);
    });
  }

  return {
    engine, auth, sent, inspect, participant,
    publish, controller,

    opens: () => opens,
    closes: () => closes,

    setTime(value) { time = value; },
    setCurrent(value) { current = value; },
    setDelivery(value) { delivery = value; },
    beforeSend(callback) { beforeSend = callback; },
    beforeOpen(callback) { beforeOpen = callback; },
    loseConnection() { connectionLost(); }
  };
}

test('Engine explicitly joins, heartbeats and departs',
  async t => {
    const h = await harness(t);

    assert.equal(h.opens(), 0);

    await h.engine.start();

    assert.equal(h.engine.getPhase(), 'active');
    assert.equal(h.opens(), 1);
    assert.equal((await h.inspect(0)).kind, 'join');

    h.setTime(now + 19_999);
    await h.engine.pulse();
    assert.equal(h.sent.length, 1);

    h.setTime(now + 20_000);
    await h.engine.pulse();

    assert.equal((await h.inspect(1)).kind, 'heartbeat');
    assert.equal((await h.inspect(1)).sequence, 1);

    assert.equal(await h.engine.leave(), 'accepted');
    assert.equal((await h.inspect(2)).kind, 'leave');
    assert.equal(h.engine.getPhase(), 'closed');
    assert.equal(h.auth.isActive(), false);
    assert.equal(h.closes(), 1);

    await assert.rejects(h.engine.start());
  }
);

test('Engine discovers remote players and bounds freshness',
  async t => {
    const h = await harness(t);

    await h.engine.start();

    const remote = await h.participant(
      '4167',
      'farcaster'
    );

    await h.publish(remote, 'join');

    assert.equal(
      h.engine.getSnapshot().players[0].identity,
      'farcaster:4167'
    );

    h.setTime(now + 40_000);

    await h.publish(remote, 'heartbeat');

    assert.equal(
      h.engine.getSnapshot().players[0].expiresAt,
      now + 60_000
    );

    h.setTime(now + 60_000);

    assert.deepEqual(
      h.engine.getSnapshot().players,
      []
    );

    await h.publish(remote, 'heartbeat');

    assert.equal(
      h.engine.getSnapshot().players.length,
      1
    );

    await h.publish(remote, 'leave');

    assert.deepEqual(
      h.engine.getSnapshot().players,
      []
    );
  }
);

test('Engine does not report unknown delivery as accepted',
  async t => {
    const h = await harness(t);

    h.setDelivery('unknown');

    await h.engine.start();

    assert.equal(h.engine.getPhase(), 'active');
    assert.equal(h.engine.getSnapshot().delivery, 'unknown');

    h.setTime(now + 20_000);
    h.setDelivery('accepted');

    await h.engine.pulse();

    assert.equal(
      h.engine.getSnapshot().delivery,
      'accepted'
    );
  }
);

test('Engine stops on identity change',
  async t => {
    const h = await harness(t);

    await h.engine.start();

    h.setCurrent(false);
    await h.engine.pulse();

    assert.equal(h.engine.getPhase(), 'failed');
    assert.equal(h.auth.isActive(), false);
    assert.equal(h.sent.length, 1);
  }
);

test('Engine stops on authorization expiration',
  async t => {
    const h = await harness(t);

    await h.engine.start();

    h.setTime(h.auth.credential.expiresAt);
    await h.engine.pulse();

    assert.equal(h.engine.getPhase(), 'failed');
    assert.equal(h.sent.length, 1);
  }
);

test('Engine stops on transport loss without reconnecting',
  async t => {
    const h = await harness(t);

    await h.engine.start();

    h.loseConnection();
    await h.engine.pulse();

    assert.equal(h.engine.getPhase(), 'failed');
    assert.equal(h.opens(), 1);
    assert.equal(h.auth.isActive(), false);
  }
);

test('Engine never overlaps heartbeat transmissions',
  async t => {
    const h = await harness(t);

    await h.engine.start();

    let entered;
    let release;

    const started = new Promise(r => { entered = r; });
    const gate = new Promise(r => { release = r; });

    h.beforeSend(async () => {
      entered();
      await gate;
    });

    h.setTime(now + 20_000);

    const pending = h.engine.pulse();

    await started;

    h.setTime(now + 40_000);
    await h.engine.pulse();

    assert.equal(h.sent.length, 2);

    release();

    await pending;
  }
);

test('Engine cancellation suppresses late connection completion',
  async t => {
    const h = await harness(t);

    let entered;
    let release;

    const started = new Promise(r => { entered = r; });
    const gate = new Promise(r => { release = r; });

    h.beforeOpen(async () => {
      entered();
      await gate;
    });

    const pending = h.engine.start();
    const rejected = assert.rejects(pending);

    await started;

    const closing = h.engine.close();

    release();

    await rejected;
    await closing;

    assert.equal(h.engine.getPhase(), 'closed');
    assert.equal(h.sent.length, 0);
    assert.equal(h.auth.isActive(), false);
    assert.equal(h.closes(), 1);
  }
);

test('Engine external cancellation prevents further publishing',
  async t => {
    const h = await harness(t);

    await h.engine.start();

    h.controller.abort();

    await h.engine.pulse();

    assert.equal(h.engine.getPhase(), 'closed');
    assert.equal(h.sent.length, 1);
    assert.equal(h.auth.isActive(), false);
  }
);


test('Engine publishes authenticated conversation frames', async t => {
  const h = await harness(t);

  await assert.rejects(() =>
    h.engine.sendConversation('Before joining')
  );

  await h.engine.start();

  assert.equal(
    await h.engine.sendConversation('Hello travelers'),
    'accepted'
  );

  const frame = await verifyTavernConversationFrame(
    h.sent[1],
    async c => c,
    h.controller.signal,
    () => now
  );

  assert.equal(frame.statement.text, 'Hello travelers');
  assert.equal(frame.statement.sequence, 0);
  assert.equal(frame.statement.fid, '21024');

  const snapshot = h.engine.getSnapshot();

  assert.equal(snapshot.conversationDelivery, 'accepted');
  assert.equal(snapshot.delivery, 'accepted');
  assert.equal(snapshot.sending, false);
});

test('Engine never retries ambiguous conversation submission', async t => {
  const h = await harness(t);

  await h.engine.start();

  h.setDelivery('unknown');

  assert.equal(
    await h.engine.sendConversation('Unconfirmed message'),
    'unknown'
  );

  assert.equal(h.sent.length, 2);
  assert.equal(
    h.engine.getSnapshot().conversationDelivery,
    'unknown'
  );
});

test('Invalid conversation text never reaches transport', async t => {
  const h = await harness(t);

  await h.engine.start();

  for (const text of ['', 'x'.repeat(1025)]) {
    await assert.rejects(() =>
      h.engine.sendConversation(text)
    );
  }

  assert.equal(h.sent.length, 1);
  assert.equal(h.engine.getPhase(), 'active');
  assert.equal(h.auth.isActive(), true);
});

test('Conversation publication excludes concurrent sends and heartbeat', async t => {
  const h = await harness(t);

  await h.engine.start();

  let release;
  let entered;

  const blocked = new Promise(resolve => {
    release = resolve;
  });

  const submitted = new Promise(resolve => {
    entered = resolve;
  });

  h.beforeSend(async () => {
    entered();
    await blocked;
  });

  const pending = h.engine.sendConversation('First');

  try {
    await submitted;

    const inFlightCount = h.sent.length;

    assert.equal(h.engine.getSnapshot().sending, true);

    await assert.rejects(() =>
      h.engine.sendConversation('Concurrent')
    );

    h.setTime(now + 20000);
    await h.engine.pulse();

    assert.equal(h.sent.length, inFlightCount);
  } finally {
    release();
    await pending;
    h.beforeSend(undefined);
  }

  assert.equal(h.sent.length, 2);

  await h.engine.pulse();

  assert.equal(h.sent.length, 3);
  assert.equal((await h.inspect(2)).kind, 'heartbeat');
});

test('Closed engine rejects further conversation publication', async t => {
  const h = await harness(t);

  await h.engine.start();
  await h.engine.close();

  await assert.rejects(() =>
    h.engine.sendConversation('After closing')
  );

  assert.deepEqual(h.engine.getSnapshot().messages, []);
  assert.equal(h.auth.isActive(), false);
});

async function privateEngineMesh(t) {
  let time = now;

  const clock = () => time;
  const ownership = async c => c;

  const participants = [];

  async function create(
    fid,
    network = 'hypersnap'
  ) {
    const controller = new AbortController();

    const key = await createSessionKey();

    const bytes = encodeTavernCredential({
      network,
      fid,
      publicKey: key.publicKey,
      joinId: key.challenge,
      issuedAt: clock(),
      expiresAt: clock() + 180000,
      proof: network === 'hypersnap'
        ? '0x' + 'ab'.repeat(20)
        : 'Synthetic SIWF',
      signature: '0x' + 'cd'.repeat(65)
    }, clock());

    const credential =
      await verifyTavernCredential(
        bytes,
        ownership,
        controller.signal,
        clock
      );

    const auth = createTavernAuthorization(
      credential,
      key.privateKey,
      bytes,
      {
        signal: controller.signal,
        isCurrent: () =>
          !controller.signal.aborted,
        clock
      }
    );

    const sent = [];

    let inbound;
    let delivery = 'accepted';
    let sendHook;

    const engine = createTavernPresenceEngine({
      authorization: auth,
      enablePrivate: true,
      signal: controller.signal,
      isCurrent: () =>
        !controller.signal.aborted,
      clock,

      receiverOptions: {
        hypersnap: ownership,
        farcaster: ownership
      },

      schedulePulse: () => () => {},

      backend: {
        async open(signal, receive) {
          signal.throwIfAborted();

          inbound = receive;

          return {
            async send(payload, signal) {
              signal.throwIfAborted();

              sent.push(new Uint8Array(payload));

              if (sendHook) await sendHook();

              signal.throwIfAborted();

              return delivery;
            },

            async close() {}
          };
        }
      }
    });

    const participant = {
      engine,
      auth,
      sent,
      controller,
      receive: payload => inbound(payload),
      snapshot: () => engine.getSnapshot(),

      setDelivery(value) {
        delivery = value;
      },

      beforeSend(callback) {
        sendHook = callback;
      }
    };

    participants.push(participant);

    await engine.start();

    return participant;
  }

  async function waitFor(predicate) {
    const deadline = Date.now() + 2000;

    while (Date.now() < deadline) {
      if (predicate()) return;

      await new Promise(resolve =>
        setTimeout(resolve, 5)
      );
    }

    assert.fail('Private engine state not observed');
  }

  async function introduce(
    sender,
    recipient,
    offset = 0
  ) {
    recipient.receive(sender.sent[offset]);

    await waitFor(() =>
      recipient.snapshot().players.some(
        player =>
          player.network ===
            sender.auth.credential.network &&
          player.fid ===
            sender.auth.credential.fid
      )
    );

    recipient.receive(sender.sent[offset + 1]);

    await waitFor(() =>
      recipient.snapshot().privatePeers.some(
        peer =>
          peer.joinId ===
            sender.auth.credential.joinId
      )
    );
  }

  function target(sender, recipient) {
    const binding = sender.snapshot()
      .privatePeers.find(peer =>
        peer.network ===
          recipient.auth.credential.network &&
        peer.fid ===
          recipient.auth.credential.fid &&
        peer.joinId ===
          recipient.auth.credential.joinId
      );

    assert.ok(binding, 'Authenticated recipient unavailable');

    return binding;
  }

  t.after(async () => {
    for (const participant of participants) {
      participant.controller.abort();

      await participant.engine.close();
    }
  });

  return {
    create,
    introduce,
    target,
    waitFor,

    advance(milliseconds) {
      time += milliseconds;
    }
  };
}

test('Private engines exchange authenticated ciphertext in both directions',
  async t => {
    const mesh = await privateEngineMesh(t);

    const a = await mesh.create('21024');
    const b = await mesh.create('21025');
    const c = await mesh.create('21026');

    for (const sender of [a, b, c]) {
      for (const recipient of [a, b, c]) {
        if (sender !== recipient) {
          await mesh.introduce(sender, recipient);
        }
      }
    }

    for (const p of [a, b, c]) {
      assert.equal(p.sent.length, 2);
      assert.equal(p.snapshot().privateReady, true);
      assert.equal(p.snapshot().privatePeers.length, 2);
    }

    const secret = 'Private A to B';

    assert.equal(
      await a.engine.sendPrivateConversation(
        mesh.target(a, b),
        secret
      ),
      'accepted'
    );

    const frame = a.sent[2];

    const wire = new TextDecoder().decode(frame);

    assert.equal(wire.includes(secret), false);

    assert.equal(
      JSON.parse(wire)[0],
      'waystone:tavern:private:message-frame'
    );

    b.receive(frame);
    c.receive(frame);

    // Sender echo cannot create duplicate history.
    a.receive(frame);

    await mesh.waitFor(() =>
      b.snapshot().privateMessages.length === 1
    );

    assert.equal(
      b.snapshot().privateMessages[0].text,
      secret
    );

    assert.equal(
      a.snapshot().privateMessages[0].text,
      secret
    );

    assert.equal(
      await b.engine.sendPrivateConversation(
        mesh.target(b, a),
        'Private B to A'
      ),
      'accepted'
    );

    a.receive(b.sent[2]);
    c.receive(b.sent[2]);

    await mesh.waitFor(() =>
      a.snapshot().privateMessages.length === 2
    );

    assert.deepEqual(
      new Set(
        a.snapshot().privateMessages.map(m => m.text)
      ),
      new Set([secret, 'Private B to A'])
    );

    // Replay and public conversation separation.
    b.receive(frame);

    assert.equal(
      b.snapshot().privateMessages.length,
      2
    );

    assert.equal(
      a.snapshot().privateMessages.length,
      2
    );

    assert.deepEqual(
      c.snapshot().privateMessages,
      []
    );

    for (const p of [a, b, c]) {
      assert.deepEqual(p.snapshot().messages, []);
    }
  }
);

test('Private engine rejects substituted recipient bindings',
  async t => {
    const mesh = await privateEngineMesh(t);

    const a = await mesh.create('21024');
    const b = await mesh.create('21025');
    const c = await mesh.create('21026');

    await mesh.introduce(b, a);
    await mesh.introduce(c, a);

    const recipient = mesh.target(a, b);

    for (const change of [
      {fid: '42'},
      {network: 'farcaster'},
      {joinId: c.auth.credential.joinId},
      {credentialDigest: 'aa'.repeat(32)},
      {
        encryptionPublicKey:
          mesh.target(a, c).encryptionPublicKey
      }
    ]) {
      await assert.rejects(() =>
        a.engine.sendPrivateConversation(
          {...recipient, ...change},
          'Must not transmit'
        )
      );
    }

    assert.equal(a.sent.length, 2);
    assert.deepEqual(
      a.snapshot().privateMessages,
      []
    );

    assert.equal(
      a.snapshot().privateReady,
      true
    );
  }
);

test('Ambiguous private submission is never retried or reused',
  async t => {
    const mesh = await privateEngineMesh(t);

    const a = await mesh.create('21024');
    const b = await mesh.create('21025');

    await mesh.introduce(b, a);

    const recipient = mesh.target(a, b);

    a.setDelivery('unknown');

    assert.equal(
      await a.engine.sendPrivateConversation(
        recipient,
        'Ambiguous submission'
      ),
      'unknown'
    );

    assert.equal(a.sent.length, 3);

    assert.equal(
      a.snapshot().privateDelivery,
      'unknown'
    );

    assert.deepEqual(
      a.snapshot().privateMessages,
      []
    );

    a.setDelivery('accepted');

    assert.equal(
      await a.engine.sendPrivateConversation(
        recipient,
        'Explicit next message'
      ),
      'accepted'
    );

    assert.equal(a.sent.length, 4);

    const sequences = a.sent.slice(2).map(
      frame => JSON.parse(
        new TextDecoder().decode(frame)
      )[3][7]
    );

    assert.deepEqual(sequences, [0, 1]);

    assert.equal(
      a.snapshot().privateMessages.length,
      1
    );
  }
);

test('Private submission excludes public sends and heartbeat',
  async t => {
    const mesh = await privateEngineMesh(t);

    const a = await mesh.create('21024');
    const b = await mesh.create('21025');

    await mesh.introduce(b, a);

    const recipient = mesh.target(a, b);

    let release;
    let entered;

    const gate = new Promise(resolve => {
      release = resolve;
    });

    const started = new Promise(resolve => {
      entered = resolve;
    });

    a.beforeSend(async () => {
      entered();
      await gate;
    });

    const pending =
      a.engine.sendPrivateConversation(
        recipient,
        'Serialized private message'
      );

    try {
      await Promise.race([
        started,
        pending.then(() => {
          assert.fail('Submission did not block');
        })
      ]);

      assert.equal(a.snapshot().sending, true);

      await assert.rejects(() =>
        a.engine.sendPrivateConversation(
          recipient,
          'Concurrent private message'
        )
      );

      await assert.rejects(() =>
        a.engine.sendConversation(
          'Concurrent public message'
        )
      );

      await a.engine.pulse();

      assert.equal(a.sent.length, 3);
    } finally {
      release();
    }

    assert.equal(await pending, 'accepted');

    assert.equal(a.snapshot().sending, false);
  }
);

test('Heartbeat refresh preserves the ephemeral encryption key',
  async t => {
    const mesh = await privateEngineMesh(t);

    const a = await mesh.create('21024');

    const original =
      a.snapshot().privateIdentity;

    mesh.advance(20000);

    await a.engine.pulse();

    assert.equal(a.sent.length, 4);

    const initial = JSON.parse(
      new TextDecoder().decode(a.sent[1])
    );

    const refreshed = JSON.parse(
      new TextDecoder().decode(a.sent[3])
    );

    assert.equal(initial[3][9], refreshed[3][9]);

    assert.ok(
      refreshed[3][10] > initial[3][10]
    );

    assert.deepEqual(
      a.snapshot().privateIdentity,
      original
    );

    assert.equal(
      a.snapshot().privateReady,
      true
    );
  }
);

test('Accepted departure invalidates selected private recipient',
  async t => {
    const mesh = await privateEngineMesh(t);

    const a = await mesh.create('21024');
    const b = await mesh.create('21025');

    await mesh.introduce(b, a);

    const recipient = mesh.target(a, b);

    assert.equal(
      await b.engine.leave(),
      'accepted'
    );

    a.receive(b.sent[2]);

    await mesh.waitFor(() =>
      a.snapshot().privatePeers.length === 0
    );

    await assert.rejects(() =>
      a.engine.sendPrivateConversation(
        recipient,
        'Departed recipient'
      )
    );

    assert.equal(a.sent.length, 2);

    // A delayed key announcement cannot revive
    // an authenticated departed session.
    a.receive(b.sent[1]);

    assert.deepEqual(
      a.snapshot().privatePeers,
      []
    );

    assert.equal(b.snapshot().privateReady, false);
    assert.equal(b.snapshot().privateIdentity, null);
  }
);

test('Expired peer announcements disable private transmission',
  async t => {
    const mesh = await privateEngineMesh(t);

    const a = await mesh.create('21024');
    const b = await mesh.create('21025');

    await mesh.introduce(b, a);

    const recipient = mesh.target(a, b);

    mesh.advance(60000);

    await a.engine.pulse();

    assert.equal(
      a.snapshot().privateReady,
      true
    );

    assert.deepEqual(
      a.snapshot().privatePeers,
      []
    );

    await assert.rejects(() =>
      a.engine.sendPrivateConversation(
        recipient,
        'Expired recipient'
      )
    );

    assert.equal(a.sent.length, 4);
  }
);

test('Closing private engine clears plaintext and key eligibility',
  async t => {
    const mesh = await privateEngineMesh(t);

    const a = await mesh.create('21024');
    const b = await mesh.create('21025');

    await mesh.introduce(b, a);

    const recipient = mesh.target(a, b);

    await a.engine.sendPrivateConversation(
      recipient,
      'Memory-only plaintext'
    );

    assert.equal(
      a.snapshot().privateMessages.length,
      1
    );

    await a.engine.close();

    const snapshot = a.snapshot();

    assert.equal(snapshot.privateReady, false);
    assert.equal(snapshot.privateIdentity, null);
    assert.deepEqual(snapshot.privatePeers, []);
    assert.deepEqual(snapshot.privateMessages, []);

    await assert.rejects(() =>
      a.engine.sendPrivateConversation(
        recipient,
        'Closed engine'
      )
    );
  }
);

test('Re-entering Tavern cannot reuse a previous private session',
  async t => {
    const mesh = await privateEngineMesh(t);

    const first = await mesh.create('21024');

    const original =
      first.snapshot().privateIdentity;

    await first.engine.close();

    const second = await mesh.create('21024');

    const replacement =
      second.snapshot().privateIdentity;

    assert.notEqual(
      replacement.joinId,
      original.joinId
    );

    assert.notEqual(
      replacement.encryptionPublicKey,
      original.encryptionPublicKey
    );

    assert.notEqual(
      replacement.credentialDigest,
      original.credentialDigest
    );

    assert.deepEqual(
      second.snapshot().privateMessages,
      []
    );
  }
);
