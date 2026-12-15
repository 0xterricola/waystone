import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

test('Tavern keyboard navigation and focus restoration', {
  timeout: 60000
}, async () => {
  const executablePath = process.env.CHROME_PATH ??
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

  assert.ok(existsSync(executablePath), 'Chrome executable exists');

  const server = await createServer({
    server: {
      host: '127.0.0.1',
      port: 0,
      strictPort: false
    },
    logLevel: 'error'
  });

  let browser;

  try {
    await server.listen();

    const address = server.httpServer.address();
    assert.ok(address && typeof address === 'object');

    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox']
    });

    const page = await browser.newPage();
    const pageErrors = [];

    page.on('pageerror', error => pageErrors.push(error.message));

    await page.goto(
      `http://127.0.0.1:${address.port}/`,
      { waitUntil: 'networkidle' }
    );

    // Title screen -> Atlas.
    await page.getByRole('button', {
      name: 'Press Start'
    }).click();

    await page.getByRole('heading', {
      name: 'CHOOSE YOUR PATH'
    }).waitFor();

    console.log('PASS: title screen enters Atlas');

    // Select the permanent Tavern destination.
    await page.getByRole('button', {
      name: 'Select Tavern'
    }).click();

    await page.locator(
      '.atlas-cartridge[data-atlas-tavern]'
    ).click();

    await page.getByRole('heading', {
      name: 'The Tavern'
    }).waitFor();

    console.log('PASS: Atlas opens Tavern');

    const back = page.locator(
      '.tavern-screen [data-tavern-back]'
    );

    await back.waitFor();

    assert.equal(
      await back.evaluate(
        element => element === document.activeElement
      ),
      true,
      'Tavern should initially focus its safe return control'
    );

    console.log('PASS: initial Tavern focus is safe');

    // Disabled identities must never receive controller focus.
    await page.keyboard.press('ArrowRight');

    assert.equal(
      await back.evaluate(
        element => element === document.activeElement
      ),
      true,
      'navigation must skip unavailable identities'
    );

    console.log('PASS: keyboard navigation skips disabled controls');

    // Return through the real Escape handler.
    await page.keyboard.press('Escape');

    await page.getByRole('heading', {
      name: 'CHOOSE YOUR PATH'
    }).waitFor();

    const atlasTavern = page.locator(
      '.atlas-cartridge[data-atlas-tavern]'
    );

    assert.equal(
      await atlasTavern.evaluate(
        element => element === document.activeElement
      ),
      true,
      'focus must return to Tavern in the Atlas'
    );

    console.log('PASS: Escape restores Atlas focus');

    assert.deepEqual(pageErrors, [], 'no browser runtime errors');

    console.log('PASS: no browser runtime errors');
  } finally {
    await browser?.close();
    await server.close();
  }
});
