import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';
import { homedir } from 'node:os';

test('Two Waystone players exchange signed Logos presence', {
  timeout: 120000
}, async () => {
  const lab = `${homedir()}/Developer/logos-browser-interop/lab`;

  const endpoint = readFileSync(
    `${lab}/runtime/peer-multiaddr.txt`, 'utf8'
  ).trim();

  const pin = process.env.INTEROP_CERT_PIN;
  assert(pin);

  const server = await createServer({
    server: {
      host: '127.0.0.1',
      port: 0
    },
    logLevel: 'error'
  });

  let browser;
  const errors = [];

  try {
    await server.listen();

    const address = server.httpServer.address();
    const origin = `http://127.0.0.1:${address.port}`;

    browser = await chromium.launch({
      executablePath:
        '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      headless: true,
      args: [`--ignore-certificate-errors-spki-list=${pin}`]
    });

    async function participant(fid) {
      const context = await browser.newContext({
        ignoreHTTPSErrors: false
      });

      const page = await context.newPage();

      page.on('pageerror', error => {
        errors.push(error.message);
      });

      page.on('console', message => {
        if (message.text().startsWith('[Tavern]')) {
          console.log(fid, message.text());
        }
      });

      await page.goto(
        `${origin}/tests/fixtures/logosPresence.html`
      );

      await page.waitForFunction(
        () => !!window.logosPresence,
        null,
        { timeout: 15000 }
      );

      const snapshot = await page.evaluate(
        ({ fid, endpoint }) =>
          window.logosPresence.start(fid, endpoint),
        { fid, endpoint }
      );

      assert.equal(snapshot.phase, 'active');
      assert.equal(snapshot.delivery, 'accepted');

      console.log(`PASS: player ${fid} joined`);

      return page;
    }

    const a = await participant('21024');
    const b = await participant('21025');

    async function observes(page, fid) {
      await page.waitForFunction(
        fid => {
          const state = window.logosPresence.snapshot();

          return state.phase === 'active' &&
            state.players.some(player =>
              player.fid === fid &&
              player.network === 'hypersnap'
            );
        },
        fid,
        { timeout: 35000 }
      );
    }

    await observes(a, '21025');
    console.log('PASS: A discovers B');

    await observes(b, '21024');
    console.log('PASS: B discovers A through heartbeat');

    assert.equal(
      await a.evaluate(
        () => window.logosPresence.leave()
      ),
      'accepted'
    );

    await b.waitForFunction(
      () => {
        const state = window.logosPresence.snapshot();

        return state.phase === 'active' &&
          !state.players.some(p => p.fid === '21024');
      },
      null,
      { timeout: 10000 }
    );

    console.log('PASS: signed departure removes remote player');

    await b.evaluate(() => window.logosPresence.close());

    assert.deepEqual(errors, []);

    console.log('PASS: no browser runtime errors');
    console.log('PASS: native Logos Tavern presence');
  } finally {
    await browser?.close();
    await server.close();
  }
});
