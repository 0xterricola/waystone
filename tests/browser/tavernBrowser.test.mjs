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

test('Tavern gamepad navigation and safe return', {
  timeout: 60000
}, async () => {
  const executablePath = process.env.CHROME_PATH ??
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

  const server = await createServer({
    server: { host: '127.0.0.1', port: 0 },
    logLevel: 'error'
  });

  let browser;

  try {
    await server.listen();

    const address = server.httpServer.address();

    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox']
    });

    const page = await browser.newPage();
    const errors = [];

    page.on('pageerror', error => errors.push(error.message));

    await page.addInitScript(() => {
      const pad = {
        buttons: Array.from({ length: 16 }, () => false),
        axes: [0, 0]
      };

      Object.defineProperty(window, '__waystoneGamepad', {
        value: pad
      });

      Object.defineProperty(navigator, 'getGamepads', {
        configurable: true,
        value: () => [{
          index: 0,
          id: 'Waystone Regression Controller',
          connected: true,
          mapping: 'standard',
          buttons: pad.buttons.map(pressed => ({
            pressed,
            touched: pressed,
            value: pressed ? 1 : 0
          })),
          axes: pad.axes,
          timestamp: performance.now()
        }]
      });
    });

    await page.goto(
      `http://127.0.0.1:${address.port}/`,
      { waitUntil: 'networkidle' }
    );

    await page.getByRole('button', {
      name: 'Press Start'
    }).click();

    await page.getByRole('heading', {
      name: 'CHOOSE YOUR PATH'
    }).waitFor();

    await page.getByRole('button', {
      name: 'Select Tavern'
    }).click();

    await page.locator(
      '.atlas-cartridge[data-atlas-tavern]'
    ).click();

    await page.getByRole('heading', {
      name: 'The Tavern'
    }).waitFor();

    await page.waitForFunction(() =>
      document.querySelector('.controller-status')
        ?.textContent?.includes('CONTROLLER')
    );

    // The controller must observe neutral input before arming.
    await page.waitForTimeout(150);

    await page.evaluate(() => {
      window.__waystoneGamepad.buttons[1] = true;
    });

    await page.getByRole('heading', {
      name: 'CHOOSE YOUR PATH'
    }).waitFor();

    const atlasTavern = page.locator(
      '.atlas-cartridge[data-atlas-tavern]'
    );

    await page.waitForFunction(() => {
      const target = document.querySelector(
        '.atlas-cartridge[data-atlas-tavern]'
      );
      return target === document.activeElement;
    });

    console.log('PASS: standard gamepad Back returns to Atlas');
    console.log('PASS: focus restored after controller navigation');

    assert.deepEqual(errors, [], 'no browser runtime errors');
    console.log('PASS: no browser runtime errors');
  } finally {
    await browser?.close();
    await server.close();
  }
});

test('Tavern controller selection never implicitly authorizes', {
  timeout: 60000
}, async () => {
  const executablePath = process.env.CHROME_PATH ??
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

  const server = await createServer({
    server: { host: '127.0.0.1', port: 0 },
    logLevel: 'error'
  });

  let browser;

  try {
    await server.listen();
    const address = server.httpServer.address();

    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox']
    });

    const page = await browser.newPage();
    const errors = [];

    page.on('pageerror', error => errors.push(error.message));

    await page.addInitScript(() => {
      const pad = {
        buttons: Array.from({ length: 16 }, () => false),
        axes: [0, 0]
      };

      Object.defineProperty(window, '__waystoneGamepad', {
        value: pad
      });

      Object.defineProperty(navigator, 'getGamepads', {
        configurable: true,
        value: () => [{
          index: 0,
          id: 'Waystone Regression Controller',
          connected: true,
          mapping: 'standard',
          buttons: pad.buttons.map(pressed => ({
            pressed,
            touched: pressed,
            value: pressed ? 1 : 0
          })),
          axes: pad.axes,
          timestamp: performance.now()
        }]
      });
    });

    await page.goto(
      `http://127.0.0.1:${address.port}/`,
      { waitUntil: 'networkidle' }
    );

    await page.getByRole('button', {
      name: 'Press Start'
    }).click();

    await page.getByRole('heading', {
      name: 'CHOOSE YOUR PATH'
    }).waitFor();

    await page.getByRole('button', {
      name: 'Select Tavern'
    }).click();

    await page.locator(
      '.atlas-cartridge[data-atlas-tavern]'
    ).click();

    await page.getByRole('heading', {
      name: 'The Tavern'
    }).waitFor();

    const back = page.locator(
      '.tavern-screen [data-tavern-back]'
    );

    await page.waitForFunction(() =>
      document.querySelector('.tavern-screen [data-tavern-back]')
        === document.activeElement
    );

    await page.waitForTimeout(150);

    // D-pad right must skip disabled identity controls.
    await page.evaluate(() => {
      window.__waystoneGamepad.buttons[15] = true;
    });

    await page.waitForTimeout(150);

    await page.evaluate(() => {
      window.__waystoneGamepad.buttons[15] = false;
    });

    await page.waitForTimeout(150);

    assert.equal(
      await back.evaluate(el => el === document.activeElement),
      true,
      'D-pad must not focus unavailable identities'
    );

    console.log('PASS: D-pad skips unavailable identities');

    // Cross selects the focused safe return action.
    await page.evaluate(() => {
      window.__waystoneGamepad.buttons[0] = true;
    });

    await page.getByRole('heading', {
      name: 'CHOOSE YOUR PATH'
    }).waitFor();

    console.log('PASS: Cross activates the focused safe control');

    await page.waitForFunction(() =>
      document.querySelector(
        '.atlas-cartridge[data-atlas-tavern]'
      ) === document.activeElement
    );

    assert.deepEqual(errors, [], 'no browser runtime errors');

    console.log('PASS: controller selection has no runtime errors');
  } finally {
    await browser?.close();
    await server.close();
  }
});

async function openTavernHarness(page, port) {
  await page.goto(
    `http://127.0.0.1:${port}/tests/fixtures/tavernHarness.html`,
    { waitUntil: 'networkidle' }
  );

  await page.getByRole('button', {
    name: /Hypersnap/
  }).click();

  await page.getByRole('button', {
    name: 'Authorize and enter via WalletConnect'
  }).click();

  await page.getByRole('heading', {
    name: 'Awaiting approval'
  }).waitFor();
}

test('Tavern cancellation disposes late authorization', {
  timeout: 60000
}, async () => {
  const executablePath = process.env.CHROME_PATH ??
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

  const server = await createServer({
    server: { host: '127.0.0.1', port: 0 },
    logLevel: 'error'
  });

  let browser;

  try {
    await server.listen();
    const address = server.httpServer.address();

    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox']
    });

    const page = await browser.newPage();
    const errors = [];

    page.on('pageerror', error => errors.push(error.message));

    await openTavernHarness(page, address.port);

    await page.waitForFunction(() =>
      window.__tavernHarness?.requested === true
    );

    await page.getByRole('button', {
      name: 'Cancel and return'
    }).click();

    await page.getByText('Returned to harness').waitFor();

    await page.waitForFunction(() =>
      window.__tavernHarness?.aborted === true
    );

    await page.evaluate(() =>
      window.__tavernHarness.resolve()
    );

    await page.waitForFunction(() =>
      window.__tavernHarness?.disposed === 1
    );

    assert.deepEqual(
      await page.evaluate(() => ({
        aborted: window.__tavernHarness.aborted,
        disposed: window.__tavernHarness.disposed
      })),
      { aborted: true, disposed: 1 }
    );

    assert.deepEqual(errors, []);

    console.log('PASS: cancellation aborts authorization');
    console.log('PASS: late authorization is disposed exactly once');
    console.log('PASS: cancellation produces no browser errors');
  } finally {
    await browser?.close();
    await server.close();
  }
});

test('Tavern unmount disposes late authorization', {
  timeout: 60000
}, async () => {
  const executablePath = process.env.CHROME_PATH ??
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

  const server = await createServer({
    server: { host: '127.0.0.1', port: 0 },
    logLevel: 'error'
  });

  let browser;

  try {
    await server.listen();
    const address = server.httpServer.address();

    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ['--no-sandbox']
    });

    const page = await browser.newPage();
    const errors = [];

    page.on('pageerror', error => errors.push(error.message));

    await openTavernHarness(page, address.port);

    await page.waitForFunction(() =>
      window.__tavernHarness?.requested === true
    );

    await page.getByRole('button', {
      name: 'Force unmount'
    }).click();

    await page.waitForFunction(() =>
      window.__tavernHarness?.aborted === true
    );

    assert.equal(
      await page.locator('.tavern-screen').count(),
      0
    );

    await page.evaluate(() =>
      window.__tavernHarness.resolve()
    );

    await page.waitForFunction(() =>
      window.__tavernHarness?.disposed === 1
    );

    assert.deepEqual(errors, []);

    console.log('PASS: unmount aborts pending authorization');
    console.log('PASS: late authorization is disposed exactly once');
    console.log('PASS: unmount produces no browser errors');
  } finally {
    await browser?.close();
    await server.close();
  }
});
