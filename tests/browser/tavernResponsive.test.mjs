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

test('Tavern navigation remains usable across viewport sizes',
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

    for (const viewport of [
      {width: 1440, height: 900},
      {width: 768, height: 1024},
      {width: 390, height: 844},
      {width: 320, height: 568}
    ]) {
      const context = await browser.newContext({
        viewport
      });

      try {
        const page = await context.newPage();
        const errors = [];

        page.on('pageerror', error => {
          errors.push(error.message);
        });

        await page.goto(origin);

        await page.getByRole('button', {
          name: 'Press Start'
        }).click();

        await page.getByRole('button', {
          name: 'Select Tavern',
          exact: true
        }).click();

        await page.locator(
          '[data-atlas-tavern]'
        ).click();

        const tavern = page.locator(
          '.tavern-screen'
        );

        await tavern.waitFor({
          state: 'visible'
        });

        const dimensions = await tavern.evaluate(
          element => ({
            width: element.clientWidth,
            content: element.scrollWidth
          })
        );

        assert.ok(
          dimensions.width > 0
        );

        assert.ok(
          dimensions.content <= dimensions.width + 1,
          `Tavern overflows at ${viewport.width}px`
        );

        const back = tavern.locator(
          '[data-tavern-back]'
        );

        await back.scrollIntoViewIfNeeded();

        assert.equal(
          await back.isEnabled(),
          true
        );

        await back.click();

        await page.locator(
          '[data-atlas-tavern]'
        ).waitFor({
          state: 'visible'
        });

        assert.deepEqual(errors, []);

        console.log(
          `PASS: ${viewport.width}x${viewport.height} navigation and Tavern layout`
        );
      } finally {
        await context.close();
      }
    }
  }
);
