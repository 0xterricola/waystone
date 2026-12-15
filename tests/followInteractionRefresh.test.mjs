import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const compiled = await build({
  entryPoints: [
    fileURLToPath(new URL(
      '../src/ui/followInteractionRefresh.ts',
      import.meta.url
    ))
  ],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
  logLevel: 'silent'
});

const { createFollowInteractionRefresh } = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text).toString('base64')
);

function queue() {
  const values = [];
  const waiters = [];

  return {
    push(value) {
      const waiter = waiters.shift();

      if (waiter) waiter(value);
      else values.push(value);
    },

    next() {
      if (values.length) {
        return Promise.resolve(values.shift());
      }

      return new Promise(resolve =>
        waiters.push(resolve)
      );
    }
  };
}

function fixture(t) {
  const reads = queue();
  const statuses = queue();
  const events = [];

  let calls = 0;

  const refresh = createFollowInteractionRefresh(
    signal => new Promise((resolve, reject) => {
      calls++;

      reads.push({ signal, resolve, reject });
    }),

    status => {
      events.push(status);
      statuses.push(status);
    }
  );

  t.after(() => refresh.stop());

  return {
    refresh,
    reads,
    statuses,
    events,
    get calls() { return calls; }
  };
}

const settle = () =>
  new Promise(resolve => setImmediate(resolve));

test('visible relationship is unavailable for mutation until confirmed',
  { timeout: 4000 }, async t => {
    const f = fixture(t);

    f.refresh.setVisible(true);

    const request = await f.reads.next();

    assert.equal(await f.statuses.next(), 'loading');

    request.resolve(true);

    assert.equal(await f.statuses.next(), 'following');
    assert.equal(f.calls, 1);
  }
);

test('lookup failure is not relationship absence',
  { timeout: 4000 }, async t => {
    const f = fixture(t);

    f.refresh.setVisible(true);

    const request = await f.reads.next();

    assert.equal(await f.statuses.next(), 'loading');

    request.reject(new Error('Node unavailable'));

    assert.equal(await f.statuses.next(), 'unavailable');

    f.refresh.setVisible(false);

    assert.equal(await f.statuses.next(), 'loading');

    f.refresh.setVisible(true);

    const replacement = await f.reads.next();

    assert.equal(await f.statuses.next(), 'loading');

    replacement.resolve(false);

    assert.equal(
      await f.statuses.next(),
      'not-following'
    );

    assert.equal(f.calls, 2);
  }
);

test('hiding discards obsolete relationship evidence',
  { timeout: 4000 }, async t => {
    const f = fixture(t);

    f.refresh.setVisible(true);

    const old = await f.reads.next();

    assert.equal(await f.statuses.next(), 'loading');

    f.refresh.setVisible(false);

    assert.equal(old.signal.aborted, true);
    assert.equal(await f.statuses.next(), 'loading');

    f.refresh.setVisible(true);

    old.resolve(true);

    const fresh = await f.reads.next();

    assert.equal(await f.statuses.next(), 'loading');

    fresh.resolve(false);

    assert.equal(
      await f.statuses.next(),
      'not-following'
    );

    assert.equal(f.events.includes('following'), false);
  }
);

test('closing the menu suppresses late relationship results',
  { timeout: 4000 }, async t => {
    const f = fixture(t);

    f.refresh.setVisible(true);

    const pending = await f.reads.next();

    assert.equal(await f.statuses.next(), 'loading');

    f.refresh.stop();

    assert.equal(pending.signal.aborted, true);

    pending.resolve(true);

    await settle();

    f.refresh.setVisible(true);

    assert.deepEqual(f.events, ['loading']);
    assert.equal(f.calls, 1);
  }
);

test('hidden relationship performs no initial discovery',
  { timeout: 4000 }, async t => {
    const f = fixture(t);

    f.refresh.setVisible(false);

    await new Promise(resolve =>
      setTimeout(resolve, 500)
    );

    assert.equal(f.calls, 0);
    assert.deepEqual(f.events, []);
  }
);

test('malformed relationship state fails closed',
  { timeout: 4000 }, async t => {
    const f = fixture(t);

    f.refresh.setVisible(true);

    const request = await f.reads.next();

    assert.equal(await f.statuses.next(), 'loading');

    request.resolve(null);

    assert.equal(
      await f.statuses.next(),
      'unavailable'
    );
  }
);
