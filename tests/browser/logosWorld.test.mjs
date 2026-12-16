import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { existsSync } from 'node:fs';

const playwright = await import('playwright')
  .catch(() => import('playwright-core'));

const { chromium } = playwright;

const endpoint = process.env.WORLD_LOGOS_ENDPOINT;
const certificatePin = process.env.INTEROP_CERT_PIN;

assert.ok(endpoint);
assert.ok(certificatePin);

const candidates = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  chromium.executablePath()
].filter(Boolean);

const executablePath = candidates.find(
  path => existsSync(path)
);

assert.ok(
  executablePath,
  'Chromium executable unavailable'
);

test('Native Logos synchronizes independent World clients',
  { timeout: 180000 },
  async t => {
    const server = await createServer({
      server: {
        host: '127.0.0.1',
        port: 0
      },
      logLevel: 'error'
    });

    await server.listen();

    const address = server.httpServer.address();

    const origin =
      `http://127.0.0.1:${address.port}`;

    let browser;

    const contexts = [];
    const pages = [];
    const errors = [];

    t.after(async () => {
      try {
        await Promise.allSettled(
          pages.map(page =>
            page.evaluate(() =>
              window.worldTest?.close()
            )
          )
        );

        await Promise.allSettled(
          contexts.map(context =>
            context.close()
          )
        );

        await browser?.close();
      } finally {
        await server.close();
      }
    });

    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: [
        `--ignore-certificate-errors-spki-list=${certificatePin}`
      ]
    });

    async function client() {
      const context = await browser.newContext();

      contexts.push(context);

      const page = await context.newPage();

      pages.push(page);

      page.on('pageerror', error => {
        errors.push(error.message);
      });

      await page.goto(
        origin + '/tests/fixtures/logosWorld.html'
      );

      await page.waitForFunction(
        () => !!window.worldTest
      );

      return page;
    }

    async function start(page, fid, location) {
      return page.evaluate(
        args => window.worldTest.start(...args),
        [endpoint, fid, location]
      );
    }

    async function snapshot(page) {
      return page.evaluate(
        () => window.worldTest.snapshot()
      );
    }

    async function expectTravelers(page, expected) {
      const sorted = [...expected].sort();

      await page.waitForFunction(
        expected => {
          const state =
            window.worldTest.snapshot();

          if (state.phase !== 'active') {
            return false;
          }

          const actual = state.travelers
            .map(traveler => traveler.fid)
            .sort();

          return JSON.stringify(actual) ===
            JSON.stringify(expected);
        },
        sorted,
        { timeout: 45000 }
      );
    }

    const a = await client();
    const b = await client();
    const c = await client();

    const identities = [];

    identities.push(await start(a, '21034', 'atlas'));
    identities.push(await start(b, '21035', 'atlas'));
    identities.push(await start(c, '21036', 'personal'));

    assert.equal(
      new Set(
        identities.map(identity => identity.joinId)
      ).size,
      3
    );

    assert.equal(
      new Set(
        identities.map(identity => identity.publicKey)
      ).size,
      3
    );

    console.log(
      'PASS: three independent browser session identities'
    );

    await expectTravelers(a, ['21035']);
    await expectTravelers(b, ['21034']);
    await expectTravelers(c, []);

    console.log(
      'PASS: shared Atlas occupancy and destination isolation'
    );

    // Fourth context observes only the Tavern topic.
    const probe = await client();

    await probe.evaluate(
      endpoint =>
        window.worldTest.startTavernProbe(endpoint),
      endpoint
    );

    await b.evaluate(() =>
      window.worldTest.move('personal')
    );

    await expectTravelers(a, []);
    await expectTravelers(b, ['21036']);
    await expectTravelers(c, ['21035']);

    assert.equal(
      (await snapshot(b)).lastAcceptedDestination.kind,
      'personal'
    );

    console.log(
      'PASS: signed world transition updates remote occupancy'
    );

    const before = await Promise.all(
      [a, b, c].map(snapshot)
    );

    const probeOutcome = await probe.evaluate(
      () => window.worldTest.sendTavernProbe()
    );

    assert.equal(probeOutcome, 'accepted');

    await new Promise(resolve =>
      setTimeout(resolve, 1500)
    );

    const after = await Promise.all(
      [a, b, c].map(snapshot)
    );

    for (let i = 0; i < after.length; i++) {
      assert.ok(
        after[i].receivedFrames >= before[i].receivedFrames
      );

      assert.equal(after[i].foreignFrames, 0);
    }

    assert.equal(
      (await snapshot(probe)).probeWorldFrames,
      0
    );

    console.log(
      'PASS: raw World and Tavern topic isolation'
    );

    await a.evaluate(() =>
      window.worldTest.move('personal')
    );

    await expectTravelers(a, ['21035', '21036']);
    await expectTravelers(b, ['21034', '21036']);
    await expectTravelers(c, ['21034', '21035']);

    console.log(
      'PASS: three travelers converge in the same world'
    );

    // Ensure departure does not race an active publication.
    await a.waitForFunction(
      () => !window.worldTest.snapshot().sending
    );

    const leaveOutcome = await a.evaluate(
      () => window.worldTest.leave()
    );

    assert.equal(leaveOutcome, 'accepted');

    await expectTravelers(b, ['21036']);
    await expectTravelers(c, ['21035']);

    assert.equal(
      (await snapshot(a)).phase,
      'closed'
    );

    assert.equal(
      (await snapshot(a)).travelers.length,
      0
    );

    console.log(
      'PASS: signed departure clears remote occupancy'
    );

    assert.deepEqual(errors, []);

    console.log('PASS: no browser runtime errors');
  }
);
