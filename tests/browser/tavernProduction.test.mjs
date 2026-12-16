import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preview } from 'vite';
import { existsSync } from 'node:fs';

const { chromium } = await import('playwright')
  .catch(() => import('playwright-core'));

const executablePath = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  chromium.executablePath()
].filter(Boolean).find(path => existsSync(path));

assert.ok(executablePath);

test('Production multiplayer remains disabled',
  { timeout: 60000 },
  async t => {
    const server = await preview({
      base: '/waystone/',
      preview: {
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
        await new Promise((resolve, reject) => {
          server.httpServer.close(error =>
            error ? reject(error) : resolve()
          );
        });
      }
    });

    const origin =
      `http://127.0.0.1:${server.httpServer.address().port}`;

    browser = await chromium.launch({
      executablePath,
      headless: true
    });

    const page = await browser.newPage();

    const errors = [];
    const sockets = [];
    const externalRequests = [];
    const healthChecks = [];

    const allowedHealthEndpoints = new Set([
      'https://haatz.quilibrium.com/v1/info',
      'https://snap.farcaster.xyz:3381/v1/info',
      'https://crackle.farcaster.xyz:3381/v1/info',
      'https://rho.farcaster.xyz:3381/v1/info',
      'https://hypersnap.rainonmeproductions.com/v1/info',
      'https://hypersnap.imgnai.com/v1/info'
    ]);

    page.on('pageerror', error => {
      errors.push(error.message);
    });

    page.on('websocket', socket => {
      sockets.push(socket.url());
    });

    await page.route('**/*', route => {
      const url = route.request().url();

      if (url.startsWith(origin + '/')) {
        return route.continue();
      }

      if (
        route.request().method() === 'GET' &&
        allowedHealthEndpoints.has(url)
      ) {
        healthChecks.push(url);
      } else {
        externalRequests.push(url);
      }

      // All external traffic remains blocked in this test.
      return route.abort();
    });

    await page.addInitScript(() => {
      window.fixtureWalletCalls = [];

      window.ethereum = {
        async request({method}) {
          window.fixtureWalletCalls.push(method);

          throw new Error(
            'Unexpected production wallet access'
          );
        }
      };
    });

    await page.goto(origin + '/waystone/');

    await page.getByRole('button', {
      name: 'Press Start'
    }).click();

    assert.equal(
      await page.locator('.living-atlas').count(),
      0
    );

    await page.getByRole('button', {
      name: 'Select Tavern',
      exact: true
    }).click();

    await page.locator(
      '[data-atlas-tavern]'
    ).click();

    const tavern = page.locator('.tavern-screen');

    await tavern.getByText(
      'Multiplayer coming soon',
      {exact: true}
    ).waitFor();

    const identities = tavern.locator(
      '.tavern-identities button'
    );

    assert.equal(await identities.count(), 2);

    for (const identity of await identities.all()) {
      assert.equal(
        await identity.isDisabled(),
        true
      );
    }

    assert.equal(
      await tavern.locator('.tavern-consent').count(),
      0
    );

    assert.equal(
      await tavern.locator('.tavern-approval').count(),
      0
    );

    await page.keyboard.press('ArrowRight');

    await page.keyboard.press('Escape');

    await page.locator(
      '[data-atlas-tavern]'
    ).waitFor({state: 'visible'});

    assert.deepEqual(
      await page.evaluate(
        () => window.fixtureWalletCalls
      ),
      []
    );

    assert.deepEqual(sockets, []);
    assert.deepEqual(externalRequests, []);

    console.log(
      `PASS: ${healthChecks.length} read-only health checks classified`
    );
    assert.deepEqual(errors, []);

    console.log(
      'PASS: production Tavern availability notice'
    );

    console.log(
      'PASS: multiplayer authorization controls disabled'
    );

    console.log(
      'PASS: no wallet requests or unexpected network activity'
    );

    console.log(
      'PASS: experimental Living Atlas absent'
    );

    console.log(
      'PASS: safe Atlas return without runtime errors'
    );
  }
);
