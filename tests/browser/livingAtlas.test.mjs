import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { existsSync } from 'node:fs';

const { chromium } = await import('playwright')
  .catch(() => import('playwright-core'));

const executablePath = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  chromium.executablePath()
].filter(Boolean).find(path => existsSync(path));

assert.ok(executablePath);

test('Living Atlas preserves explicit guest participation boundaries',
  { timeout: 90000 },
  async t => {
    const server = await createServer({
      server: {
        host: '127.0.0.1',
        port: 0
      },
      logLevel: 'error'
    });

    let browser;

    t.after(async () => {
      try {
        await browser?.close();
      } finally {
        await server.close();
      }
    });

    await server.listen();

    const origin =
      `http://127.0.0.1:${server.httpServer.address().port}`;

    browser = await chromium.launch({
      executablePath,
      headless: true
    });

    const context = await browser.newContext();
    const page = await context.newPage();

    const errors = [];
    const sockets = [];
    const writes = [];

    page.on('pageerror', error => {
      errors.push(error.message);
    });

    page.on('websocket', socket => {
      if (!socket.url().startsWith(origin.replace('http:', 'ws:'))) {
        sockets.push(socket.url());
      }
    });

    page.on('request', request => {
      if (
        request.method() === 'POST' &&
        !request.url().startsWith(origin)
      ) {
        writes.push(request.url());
      }
    });

    await page.goto(origin);

    const panel = page.locator('.living-atlas');

    assert.equal(await panel.count(), 0);

    await page.getByRole('button', {
      name: 'Press Start'
    }).click();

    await panel.waitFor({state: 'visible'});

    assert.equal(
      await panel.getByRole('status').textContent(),
      'Offline'
    );

    assert.equal(
      await panel.getByRole('checkbox').count(),
      0
    );

    console.log(
      'PASS: multiplayer disabled by default'
    );

    await panel.getByRole('button', {
      name: 'Join multiplayer'
    }).click();

    assert.equal(
      await panel.getByRole('button', {
        name: 'Farcaster · Not connected'
      }).isDisabled(),
      true
    );

    assert.equal(
      await panel.getByRole('button', {
        name: 'Hypersnap · Not connected'
      }).isDisabled(),
      true
    );

    assert.equal(
      await panel.getByRole('checkbox').isDisabled(),
      true
    );

    for (const name of [
      'Browser wallet',
      'WalletConnect'
    ]) {
      assert.equal(
        await panel.getByRole('button', {
          name,
          exact: true
        }).isDisabled(),
        true
      );
    }

    console.log(
      'PASS: guest cannot authorize multiplayer'
    );

    await panel.getByRole('button', {
      name: 'Cancel',
      exact: true
    }).click();

    assert.equal(
      await panel.getByRole('checkbox').count(),
      0
    );

    const next = page.getByRole('button', {
      name: 'Next cartridge'
    });

    for (let i = 0; i < 3; i++) {
      if (await next.isDisabled()) break;

      await next.click();

      assert.equal(
        await panel.getByRole('status').textContent(),
        'Offline'
      );
    }

    console.log(
      'PASS: carousel browsing does not activate multiplayer'
    );

    await page.getByRole('button', {
      name: 'Select Tavern',
      exact: true
    }).click();

    await page.locator(
      '[data-atlas-tavern]'
    ).click();

    await page.locator(
      '.tavern-screen'
    ).waitFor({state: 'visible'});

    await panel.waitFor({state: 'hidden'});

    console.log(
      'PASS: Tavern remains a separate destination'
    );

    await page.reload();

    assert.equal(await panel.count(), 0);

    await page.getByRole('button', {
      name: 'Press Start'
    }).click();

    await panel.waitFor({state: 'visible'});

    assert.equal(
      await panel.getByRole('status').textContent(),
      'Offline'
    );

    console.log(
      'PASS: multiplayer does not persist across reload'
    );

    assert.deepEqual(sockets, []);
    assert.deepEqual(writes, []);
    assert.deepEqual(errors, []);

    console.log(
      'PASS: no external WebSocket connections, POST requests or runtime errors'
    );
  }
);

test('Living Atlas enforces consent and cancels pending wallet approval',
  { timeout: 90000 },
  async t => {
    const server = await createServer({
      server: {
        host: '127.0.0.1',
        port: 0
      },
      logLevel: 'error'
    });

    let browser;

    t.after(async () => {
      try {
        await browser?.close();
      } finally {
        await server.close();
      }
    });

    await server.listen();

    const origin =
      `http://127.0.0.1:${server.httpServer.address().port}`;

    browser = await chromium.launch({
      executablePath,
      headless: true
    });

    const page = await browser.newPage();

    const errors = [];
    const sockets = [];
    const externalWrites = [];

    page.on('pageerror', error => {
      errors.push(error.message);
    });

    page.on('websocket', socket => {
      if (
        !socket.url().startsWith(
          origin.replace('http:', 'ws:')
        )
      ) {
        sockets.push(socket.url());
      }
    });

    await page.route('**/*', async route => {
      const request = route.request();

      if (
        request.url().startsWith(origin + '/')
      ) {
        return route.continue();
      }

      if (request.method() === 'POST') {
        externalWrites.push(request.url());
      }

      // Fixture must never contact real approval
      // providers or submit a network transaction.
      return route.abort();
    });

    await page.addInitScript(() => {
      const requests = [];
      const pending = [];

      window.approvalFixture = {
        requests,

        resolvePending() {
          for (const resolve of pending.splice(0)) {
            resolve([]);
          }
        }
      };

      window.ethereum = {
        request({method}) {
          requests.push(method);

          if (method === 'eth_requestAccounts') {
            return new Promise(resolve => {
              pending.push(resolve);
            });
          }

          return Promise.reject(
            new Error('Unexpected wallet operation')
          );
        }
      };
    });

    await page.goto(
      origin + '/tests/fixtures/livingAtlas.html'
    );

    const panel = page.locator('.living-atlas');

    const consent = panel.getByRole('checkbox');

    const status = panel.getByRole('status');

    const browserWallet = panel.getByRole('button', {
      name: 'Browser wallet',
      exact: true
    });

    async function expectStatus(value) {
      await page.waitForFunction(
        expected =>
          document.querySelector(
            '.living-atlas [role="status"]'
          )?.textContent?.trim() === expected,
        value
      );
    }

    async function chooseHypersnap() {
      await panel.getByRole('button', {
        name: 'Hypersnap · #21034',
        exact: true
      }).click();
    }

    async function beginWalletApproval(count) {
      await chooseHypersnap();

      await consent.check();

      await browserWallet.click();

      await expectStatus('authorizing');

      await page.waitForFunction(
        expected =>
          window.approvalFixture.requests
            .filter(method =>
              method === 'eth_requestAccounts'
            ).length === expected,
        count
      );
    }

    async function resolvePending() {
      await page.evaluate(() =>
        window.approvalFixture.resolvePending()
      );
    }

    await panel.waitFor({state: 'visible'});

    assert.equal(
      await status.textContent(),
      'Offline'
    );

    await panel.getByRole('button', {
      name: 'Join multiplayer'
    }).click();

    await chooseHypersnap();

    assert.equal(await consent.isChecked(), false);
    assert.equal(await browserWallet.isDisabled(), true);

    await consent.check();

    assert.equal(await browserWallet.isEnabled(), true);

    await panel.getByRole('button', {
      name: 'Farcaster · #21035',
      exact: true
    }).click();

    assert.equal(await consent.isChecked(), false);

    assert.equal(
      await panel.getByRole('button', {
        name: 'Approve with Farcaster'
      }).isDisabled(),
      true
    );

    assert.deepEqual(
      await page.evaluate(() =>
        window.approvalFixture.requests
      ),
      []
    );

    console.log(
      'PASS: identity selection resets consent without requesting approval'
    );

    await beginWalletApproval(1);

    await panel.getByRole('button', {
      name: 'Cancel',
      exact: true
    }).click();

    await expectStatus('Offline');

    await resolvePending();

    assert.equal(await consent.isChecked(), false);

    console.log(
      'PASS: explicit cancellation invalidates pending wallet approval'
    );

    await beginWalletApproval(2);

    await page.getByRole('button', {
      name: 'Fixture disconnect accounts'
    }).click();

    await expectStatus('Offline');

    await resolvePending();

    assert.equal(await consent.isChecked(), false);

    console.log(
      'PASS: account disconnection invalidates pending approval'
    );

    await page.getByRole('button', {
      name: 'Fixture restore accounts'
    }).click();

    await beginWalletApproval(3);

    await page.getByRole('button', {
      name: 'Fixture enter Tavern'
    }).click();

    await panel.waitFor({state: 'hidden'});

    await resolvePending();

    await page.getByRole('button', {
      name: 'Fixture return Atlas'
    }).click();

    await panel.waitFor({state: 'visible'});

    await expectStatus('Offline');

    assert.equal(await consent.isChecked(), false);

    assert.deepEqual(
      await page.evaluate(() =>
        window.approvalFixture.requests
      ),
      [
        'eth_requestAccounts',
        'eth_requestAccounts',
        'eth_requestAccounts'
      ]
    );

    assert.deepEqual(sockets, []);
    assert.deepEqual(externalWrites, []);
    assert.deepEqual(errors, []);

    console.log(
      'PASS: Tavern navigation cancels pending World approval'
    );

    console.log(
      'PASS: no signing requests, external writes, transport connections or runtime errors'
    );
  }
);
