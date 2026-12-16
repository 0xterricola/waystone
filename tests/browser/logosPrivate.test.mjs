import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';

test('Three Waystone travelers use encrypted native Logos conversations', {
  timeout: 180000
}, async () => {
  const lab =
    `${homedir()}/Developer/logos-browser-interop/lab`;

  const endpoint = readFileSync(
    `${lab}/runtime/peer-multiaddr.txt`,
    'utf8'
  ).trim();

  const pin = process.env.INTEROP_CERT_PIN;

  assert.ok(pin, 'Native TLS pin required');

  const server = await createServer({
    server: {
      host: '127.0.0.1',
      port: 0
    },
    logLevel: 'error'
  });

  let browser;

  const errors = [];
  const participants = [];

  const run = randomUUID();

  async function snapshot(page) {
    return page.evaluate(
      () => window.logosPresence.snapshot()
    );
  }

  try {
    await server.listen();

    const address = server.httpServer.address();

    const origin =
      `http://127.0.0.1:${address.port}`;

    browser = await chromium.launch({
      executablePath:
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',

      headless: true,

      args: [
        `--ignore-certificate-errors-spki-list=${pin}`
      ]
    });

    async function participant(fid) {
      const context = await browser.newContext({
        ignoreHTTPSErrors: false
      });

      const page = await context.newPage();

      participants.push(page);

      page.on('pageerror', error => {
        errors.push(error.name);
      });

      await page.goto(
        `${origin}/tests/fixtures/logosPresence.html`
      );

      await page.waitForFunction(
        () => !!window.logosPresence,
        null,
        { timeout: 15000 }
      );

      const state = await page.evaluate(
        ({ fid, endpoint }) =>
          window.logosPresence.start(
            fid,
            endpoint,
            true
          ),
        { fid, endpoint }
      );

      assert.equal(state.phase, 'active');
      assert.equal(state.delivery, 'accepted');
      assert.equal(state.privateReady, true);

      assert.ok(state.privateIdentity);

      console.log(
        `PASS: traveler ${fid} joined with ephemeral encryption`
      );

      return page;
    }

    const a = await participant('21034');
    const b = await participant('21035');
    const c = await participant('21036');

    const identities = await Promise.all(
      [a, b, c].map(async page =>
        (await snapshot(page)).privateIdentity
      )
    );

    assert.equal(
      new Set(
        identities.map(p => p.encryptionPublicKey)
      ).size,
      3
    );

    assert.equal(
      new Set(
        identities.map(p => p.joinId)
      ).size,
      3
    );

    console.log(
      'PASS: independent browser encryption keys and sessions'
    );

    async function discovers(page, peer) {
      await page.waitForFunction(
        peer => {
          const state =
            window.logosPresence.snapshot();

          return state.phase === 'active' &&
            state.privateReady &&
            state.privatePeers.some(p =>
              p.network === peer.network &&
              p.fid === peer.fid &&
              p.joinId === peer.joinId &&
              p.credentialDigest ===
                peer.credentialDigest &&
              p.encryptionPublicKey ===
                peer.encryptionPublicKey
            );
        },
        peer,
        { timeout: 45000 }
      );
    }

    const pages = [a, b, c];

    await Promise.all(
      pages.flatMap((page, index) =>
        identities
          .filter((_, i) => i !== index)
          .map(peer => discovers(page, peer))
      )
    );

    console.log(
      'PASS: all six directed authenticated key discoveries'
    );

    async function sendPrivate(
      page,
      recipient,
      text
    ) {
      assert.equal(
        await page.evaluate(
          ({ joinId, text }) =>
            window.logosPresence.sendPrivate(
              joinId,
              text
            ),
          {
            joinId: recipient.joinId,
            text
          }
        ),
        'accepted'
      );
    }

    async function receivesPrivate(
      page,
      sender,
      recipient,
      text
    ) {
      await page.waitForFunction(
        ({ sender, recipient, text }) => {
          const state =
            window.logosPresence.snapshot();

          return state.phase === 'active' &&
            state.privateMessages.some(m =>
              m.sender.joinId === sender.joinId &&
              m.recipient.joinId ===
                recipient.joinId &&
              m.sender.credentialDigest ===
                sender.credentialDigest &&
              m.recipient.credentialDigest ===
                recipient.credentialDigest &&
              m.text === text
            );
        },
        { sender, recipient, text },
        { timeout: 15000 }
      );
    }

    const [identityA, identityB] = identities;

    const messages = [
      `${run}: private A to B`,
      `${run}: private B to A`,
      `${run}: second private A to B`,
      `${run}: second private B to A`
    ];

    for (let i = 0; i < messages.length; i++) {
      const fromA = i % 2 === 0;

      const sender = fromA ? a : b;
      const recipient = fromA ? b : a;

      const source =
        fromA ? identityA : identityB;

      const target =
        fromA ? identityB : identityA;

      await sendPrivate(
        sender,
        target,
        messages[i]
      );

      await receivesPrivate(
        recipient,
        source,
        target,
        messages[i]
      );

      await receivesPrivate(
        sender,
        source,
        target,
        messages[i]
      );

      console.log(
        `PASS: native encrypted message ${i + 1}/4`
      );
    }

    console.log(
      'PASS: bidirectional native Logos encrypted conversation'
    );

    // A public message provides an additional
    // positive transport observation for all clients.

    const publicText = `${run}: public Tavern message`;

    assert.equal(
      await a.evaluate(
        text => window.logosPresence.send(text),
        publicText
      ),
      'accepted'
    );

    for (const page of pages) {
      await page.waitForFunction(
        ({ fid, text }) =>
          window.logosPresence.snapshot()
            .messages.some(m =>
              m.fid === fid &&
              m.text === text
            ),
        {
          fid: identityA.fid,
          text: publicText
        },
        { timeout: 15000 }
      );
    }

    console.log(
      'PASS: public conversation remains functional on all clients'
    );

    // Allow outstanding asynchronous receive
    // operations to settle before negative assertions.

    await new Promise(resolve =>
      setTimeout(resolve, 1500)
    );

    for (const page of [a, b]) {
      const state = await snapshot(page);

      assert.equal(
        state.privateMessages.length,
        4
      );

      assert.equal(
        new Set(
          state.privateMessages.map(m => m.id)
        ).size,
        4
      );

      assert.deepEqual(
        new Set(
          state.privateMessages.map(m => m.text)
        ),
        new Set(messages)
      );

      for (const identity of [
        identityA,
        identityB
      ]) {
        assert.deepEqual(
          state.privateMessages
            .filter(m =>
              m.sender.joinId === identity.joinId
            )
            .map(m => m.sequence)
            .sort((a, b) => a - b),
          [0, 1]
        );
      }
    }

    const observer = await snapshot(c);

    assert.equal(observer.phase, 'active');

    assert.deepEqual(
      observer.privateMessages,
      []
    );

    for (const page of pages) {
      const state = await snapshot(page);

      assert.equal(state.messages.length, 1);

      assert.equal(
        state.messages[0].text,
        publicText
      );
    }

    console.log(
      'PASS: exactly four attributed private messages per intended client'
    );

    console.log(
      'PASS: independent sender sequences and no duplicate echoes'
    );

    console.log(
      'PASS: third-party private history remains empty'
    );

    console.log(
      'PASS: private plaintext absent from public conversation history'
    );

    assert.equal(
      await a.evaluate(
        () => window.logosPresence.leave()
      ),
      'accepted'
    );

    for (const page of [b, c]) {
      await page.waitForFunction(
        departed => {
          const state =
            window.logosPresence.snapshot();

          return state.phase === 'active' &&
            !state.privatePeers.some(p =>
              p.joinId === departed.joinId
            ) &&
            !state.players.some(p =>
              p.identity ===
                `${departed.network}:${departed.fid}`
            );
        },
        identityA,
        { timeout: 15000 }
      );
    }

    await assert.rejects(() =>
      b.evaluate(
        joinId =>
          window.logosPresence.sendPrivate(
            joinId,
            'Must not transmit'
          ),
        identityA.joinId
      )
    );

    const departed = await snapshot(a);

    assert.equal(departed.privateReady, false);
    assert.equal(departed.privateIdentity, null);
    assert.deepEqual(departed.privateMessages, []);

    console.log(
      'PASS: signed departure invalidates private recipient'
    );

    for (const page of [b, c]) {
      await page.evaluate(
        () => window.logosPresence.close()
      );

      const state = await snapshot(page);

      assert.equal(state.privateReady, false);
      assert.equal(state.privateIdentity, null);
      assert.deepEqual(state.privatePeers, []);
      assert.deepEqual(state.privateMessages, []);
    }

    console.log(
      'PASS: private session state and plaintext cleared'
    );

    assert.deepEqual(errors, []);

    console.log(
      'PASS: no browser runtime errors'
    );

    console.log(
      'PASS: native Logos encrypted Tavern acceptance'
    );
  } finally {
    await Promise.allSettled(
      participants.map(page =>
        page.evaluate(() =>
          window.logosPresence?.close()
        )
      )
    );

    await browser?.close();
    await server.close();
  }
});
