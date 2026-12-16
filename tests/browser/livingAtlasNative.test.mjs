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

const certificatePin =
  process.env.INTEROP_CERT_PIN;

assert.ok(certificatePin);
assert.ok(process.env.VITE_TAVERN_LOGOS_ENDPOINT);

test('Rendered travelers discover each other over native Logos',
  { timeout: 300000 },
  async t => {
    const custody = new Map();

    // Substitute only custody resolution.
    // Application signature validation remains intact.
    const fixturePlugin = {
      name: 'test-only-synthetic-custody',
      enforce: 'pre',

      transform(code, id) {
        if (
          !id.split('?')[0].endsWith(
            '/src/auth/hypersnapRegistry.ts'
          )
        ) return;

        const marker =
          'export async function resolveHypersnapCustody(';

        assert.ok(code.includes(marker));

        return code.replace(
          marker,
          `export async function resolveHypersnapCustody(
            address: string,
            signal: AbortSignal
          ): Promise<CustodyRecord> {
            signal.throwIfAborted();

            const response = await fetch(
              '/__fixture_custody?address=' +
              encodeURIComponent(address),
              { signal }
            );

            if (!response.ok) {
              throw new Error('Unknown fixture custody');
            }

            return response.json();
          }

          async function originalResolveHypersnapCustody(`
        );
      },

      configureServer(server) {
        server.middlewares.use(
          '/__fixture_custody',
          (request, response) => {
            const url = new URL(
              request.url,
              'http://localhost'
            );

            const address =
              url.searchParams.get('address');

            const fid = custody.get(address);

            response.statusCode = fid ? 200 : 404;

            response.setHeader(
              'Content-Type',
              'application/json'
            );

            response.end(
              JSON.stringify({fid})
            );
          }
        );
      }
    };

    const server = await createServer({
      plugins: [fixturePlugin],
      server: {
        host: '127.0.0.1',
        port: 0
      },
      logLevel: 'error'
    });

    let browser;

    const contexts = [];
    const errors = [];

    t.after(async () => {
      try {
        await Promise.allSettled(
          contexts.map(context => context.close())
        );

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
      headless: true,
      args: [
        `--ignore-certificate-errors-spki-list=${certificatePin}`
      ]
    });

    async function client(fid) {
      const context = await browser.newContext();

      contexts.push(context);

      const page = await context.newPage();

      page.on('pageerror', error => {
        errors.push(error.message);
      });

      // Block external HTTP requests. Native Logos
      // WebSocket traffic uses the local test mesh.
      await page.route('**/*', route => {
        const url = route.request().url();

        return url.startsWith(origin + '/')
          ? route.continue()
          : route.abort();
      });

      await page.goto(
        origin +
        '/tests/fixtures/livingAtlas.html' +
        '?native=1&fid=' + fid
      );

      await page.waitForFunction(
        () => !!window.fixtureWallet
      );

      const address = await page.evaluate(
        () => window.fixtureWallet.address
      );

      assert.equal(custody.has(address), false);

      custody.set(address, fid);

      const panel = page.locator('.living-atlas');

      await panel.getByRole('button', {
        name: 'Join multiplayer'
      }).click();

      await panel.getByRole('button', {
        name: `Hypersnap · #${fid}`,
        exact: true
      }).click();

      await panel.getByRole('checkbox').check();

      await panel.getByRole('button', {
        name: 'Browser wallet',
        exact: true
      }).click();

      await page.waitForFunction(
        () => document.querySelector(
          '.living-atlas [role="status"]'
        )?.textContent?.trim() === 'Connected',
        null,
        {timeout: 45000}
      );

      assert.deepEqual(
        await page.evaluate(
          () => window.fixtureWallet.calls
        ),
        [
          'eth_requestAccounts',
          'personal_sign',
          'eth_accounts'
        ]
      );

      console.log(
        `PASS: rendered traveler ${fid} joined with real wallet signature`
      );

      return {page, panel, context};
    }

    async function expectRoster(client, fids) {
      await client.page.waitForFunction(
        expected => {
          const entries = Array.from(
            document.querySelectorAll(
              '.living-atlas-roster li'
            )
          );

          const actual = entries.map(entry => {
            const text = entry.textContent ?? '';

            return text.match(
              /FID\s+(\d+)/
            )?.[1];
          }).sort();

          return JSON.stringify(actual) ===
            JSON.stringify([...expected].sort());
        },
        fids,
        {timeout: 45000}
      );
    }

    const a = await client('21034');
    const b = await client('21035');

    await expectRoster(a, ['21035']);
    await expectRoster(b, ['21034']);

    console.log(
      'PASS: authenticated remote travelers rendered in Atlas'
    );

    await b.page.getByRole('button', {
      name: 'Fixture enter Personal World'
    }).click();

    await expectRoster(a, []);
    await expectRoster(b, []);

    console.log(
      'PASS: rendered occupancy isolates separate worlds'
    );

    await a.page.getByRole('button', {
      name: 'Fixture enter Personal World'
    }).click();

    await expectRoster(a, ['21035']);
    await expectRoster(b, ['21034']);

    console.log(
      'PASS: rendered travelers converge in Personal World'
    );

    await b.panel.getByRole('button', {
      name: 'Leave multiplayer'
    }).click();

    await b.panel.waitFor({
      state: 'hidden'
    });

    await expectRoster(a, []);

    console.log(
      'PASS: departure removes remote rendered traveler'
    );

    await a.page.getByRole('button', {
      name: 'Fixture enter Tavern'
    }).click();

    await a.panel.waitFor({
      state: 'hidden'
    });

    console.log(
      'PASS: entering Tavern terminates World participation'
    );

    // A fresh independent browser joins before
    // deliberate connection interruption.
    const c = await client('21036');
    const d = await client('21037');

    await expectRoster(c, ['21037']);
    await expectRoster(d, ['21036']);

    // Interrupt only this browser's network.
    // Do not stop or modify the native Logos nodes.
    await c.context.setOffline(true);

    // Existing WebSockets may survive offline emulation.
    // Explicitly terminate the browser's network sockets.
    const cdp = await c.context.newCDPSession(c.page);

    await cdp.send('Network.enable');

    await cdp.send('Network.emulateNetworkConditions', {
      offline: true,
      latency: 0,
      downloadThroughput: 0,
      uploadThroughput: 0
    });

    await c.page.waitForFunction(
      () => {
        const panel =
          document.querySelector('.living-atlas');

        const status = panel?.querySelector(
          '[role="status"]'
        )?.textContent?.trim();

        return status === 'failed' ||
          status === 'Offline';
      },
      null,
      {timeout: 45000}
    );

    assert.equal(
      await c.panel.locator(
        '.living-atlas-roster li'
      ).count(),
      0
    );

    console.log(
      'PASS: interrupted native connection clears local participation'
    );

    // No signed departure is assumed delivered.
    // The remote statement must expire independently.
    await d.page.waitForFunction(
      () => document.querySelectorAll(
        '.living-atlas-roster li'
      ).length === 0,
      null,
      {timeout: 75000}
    );

    console.log(
      'PASS: remote occupancy expires after network interruption'
    );

    await cdp.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: 0,
      downloadThroughput: -1,
      uploadThroughput: -1
    });

    await c.context.setOffline(false);

    await new Promise(resolve =>
      setTimeout(resolve, 3000)
    );

    assert.notEqual(
      await c.panel.getByRole(
        'status'
      ).textContent(),
      'Connected'
    );

    assert.deepEqual(
      await c.page.evaluate(
        () => window.fixtureWallet.calls
      ),
      [
        'eth_requestAccounts',
        'personal_sign',
        'eth_accounts'
      ]
    );

    console.log(
      'PASS: restored network does not silently reauthorize participation'
    );

    await d.panel.getByRole('button', {
      name: 'Leave multiplayer'
    }).click();

    assert.deepEqual(errors, []);

    console.log(
      'PASS: no browser runtime errors'
    );
  }
);
