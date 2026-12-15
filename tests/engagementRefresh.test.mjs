import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const { outputText } = ts.transpileModule(
  readFileSync(
    new URL('../src/protocol/engagementRefresh.ts', import.meta.url),
    'utf8'
  ),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext
    }
  }
);

const {
  createEngagementRefresh,
  ENGAGEMENT_INITIAL_DELAY_MS: INITIAL,
  ENGAGEMENT_REFRESH_MS: INTERVAL,
  ENGAGEMENT_INVALIDATION_MS: INVALIDATION
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

async function settle() {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
}

function fakeClock() {
  let now = 0;
  let sequence = 0;
  const tasks = new Map();

  return {
    schedule(callback, delay) {
      const id = ++sequence;
      tasks.set(id, { at: now + delay, callback });
      return () => tasks.delete(id);
    },

    async advance(ms) {
      const end = now + ms;

      await settle();

      while (true) {
        const next = [...tasks.entries()]
          .filter(([, task]) => task.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];

        if (!next) break;

        const [id, task] = next;
        tasks.delete(id);
        now = task.at;
        task.callback();

        await settle();
      }

      now = end;
      await settle();
    },

    pending() {
      return tasks.size;
    }
  };
}

function deferred() {
  let resolve;
  let reject;

  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });

  return { promise, resolve, reject };
}

function fixture(read = async () => 1) {
  const clock = fakeClock();
  const results = [];
  const requests = [];
  let errors = 0;

  const refresh = createEngagementRefresh({
    schedule: clock.schedule,
    read(signal) {
      requests.push(signal);
      return read(signal);
    },
    onResult(result) {
      results.push(result);
    },
    onError() {
      errors++;
    }
  });

  return {
    clock,
    refresh,
    results,
    requests,
    errors: () => errors
  };
}

test('inactive refresh performs no work', async () => {
  const f = fixture();

  await f.clock.advance(INTERVAL * 3);

  assert.equal(f.requests.length, 0);
  assert.equal(f.clock.pending(), 0);
});

test('initial activation preserves navigation debounce', async () => {
  const f = fixture();

  f.refresh.setActive(true);

  await f.clock.advance(INITIAL - 1);
  assert.equal(f.requests.length, 0);

  await f.clock.advance(1);
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.results, [1]);

  f.refresh.stop();
});

test('leaving during debounce prevents request', async () => {
  const f = fixture();

  f.refresh.setActive(true);
  await f.clock.advance(100);

  f.refresh.setActive(false);
  await f.clock.advance(INTERVAL);

  assert.equal(f.requests.length, 0);
  assert.equal(f.clock.pending(), 0);
});

test('periodic snapshots may decrease', async () => {
  let count = 6;
  const f = fixture(async () => count--);

  f.refresh.setActive(true);
  await f.clock.advance(INITIAL);

  await f.clock.advance(INTERVAL - 1);
  assert.deepEqual(f.results, [6]);

  await f.clock.advance(1);
  await f.clock.advance(INTERVAL);

  assert.deepEqual(f.results, [6, 5, 4]);

  f.refresh.stop();
});

test('slow requests never overlap', async () => {
  const first = deferred();
  const f = fixture(() => first.promise);

  f.refresh.setActive(true);
  await f.clock.advance(INITIAL);

  await f.clock.advance(INTERVAL * 3);

  assert.equal(f.requests.length, 1);
  assert.equal(f.clock.pending(), 0);

  first.resolve(6);
  await settle();

  await f.clock.advance(INTERVAL - 1);
  assert.equal(f.requests.length, 1);

  await f.clock.advance(1);
  assert.equal(f.requests.length, 2);

  f.refresh.stop();
});

test('hidden state pauses polling and restoration refreshes immediately', async () => {
  const f = fixture();

  f.refresh.setActive(true);
  await f.clock.advance(INITIAL);

  f.refresh.setActive(false);
  await f.clock.advance(INTERVAL * 3);

  assert.equal(f.requests.length, 1);
  assert.equal(f.clock.pending(), 0);

  f.refresh.setActive(true);
  await f.clock.advance(0);

  assert.equal(f.requests.length, 2);

  f.refresh.stop();
});

test('hidden in-flight response cannot publish', async () => {
  const first = deferred();
  const f = fixture(() => first.promise);

  f.refresh.setActive(true);
  await f.clock.advance(INITIAL);

  f.refresh.setActive(false);

  assert.equal(f.requests[0].aborted, true);

  first.resolve(99);
  await settle();

  assert.deepEqual(f.results, []);
  assert.equal(f.errors(), 0);
  assert.equal(f.clock.pending(), 0);
});

test('rapid restoration waits for cancelled request to settle', async () => {
  const first = deferred();
  let calls = 0;

  const f = fixture(() =>
    ++calls === 1 ? first.promise : Promise.resolve(5)
  );

  f.refresh.setActive(true);
  await f.clock.advance(INITIAL);

  f.refresh.setActive(false);
  f.refresh.setActive(true);

  await f.clock.advance(INTERVAL * 2);
  assert.equal(f.requests.length, 1);

  first.resolve(99);
  await settle();
  await f.clock.advance(0);

  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.results, [5]);

  f.refresh.stop();
});

test('transient failures do not replace last successful snapshot', async () => {
  let calls = 0;

  const f = fixture(async () => {
    calls++;

    if (calls === 2) {
      throw new Error('Temporary node failure');
    }

    return calls === 1 ? 6 : 4;
  });

  f.refresh.setActive(true);
  await f.clock.advance(INITIAL);
  await f.clock.advance(INTERVAL);

  assert.deepEqual(f.results, [6]);
  assert.equal(f.errors(), 1);

  await f.clock.advance(INTERVAL);

  assert.deepEqual(f.results, [6, 4]);

  f.refresh.stop();
});

test('duplicate activation does not schedule duplicate work', async () => {
  const f = fixture();

  f.refresh.setActive(true);
  f.refresh.setActive(true);
  f.refresh.setActive(true);

  assert.equal(f.clock.pending(), 1);

  await f.clock.advance(INITIAL);

  assert.equal(f.requests.length, 1);
  assert.equal(f.clock.pending(), 1);

  f.refresh.stop();
});

test('stopped lifecycle cannot publish obsolete target results', async () => {
  const obsolete = deferred();

  const previous = fixture(() => obsolete.promise);
  const current = fixture(async () => 3);

  previous.refresh.setActive(true);
  await previous.clock.advance(INITIAL);

  previous.refresh.stop();

  current.refresh.setActive(true);
  await current.clock.advance(INITIAL);

  obsolete.resolve(999);
  await settle();

  assert.equal(previous.requests[0].aborted, true);
  assert.deepEqual(previous.results, []);
  assert.deepEqual(current.results, [3]);
  assert.equal(previous.clock.pending(), 0);

  previous.refresh.setActive(true);
  await previous.clock.advance(INTERVAL);

  assert.equal(previous.requests.length, 1);

  current.refresh.stop();
});

test('aborted request rejection is not a visible error', async () => {
  const first = deferred();
  const f = fixture(() => first.promise);

  f.refresh.setActive(true);
  await f.clock.advance(INITIAL);

  f.refresh.setActive(false);

  first.reject(new Error('Aborted'));
  await settle();

  assert.equal(f.errors(), 0);
  assert.deepEqual(f.results, []);
  assert.equal(f.clock.pending(), 0);
});

test('stop cancels pending periodic refresh', async () => {
  const f = fixture();

  f.refresh.setActive(true);
  await f.clock.advance(INITIAL);

  f.refresh.stop();

  await f.clock.advance(INTERVAL * 3);

  assert.equal(f.requests.length, 1);
  assert.equal(f.clock.pending(), 0);
});


test('invalidation replaces periodic timer and coalesces duplicates', async () => {
  const f = fixture();

  f.refresh.setActive(true);
  await f.clock.advance(INITIAL);

  f.refresh.invalidate();
  f.refresh.invalidate();

  await f.clock.advance(INVALIDATION - 1);

  f.refresh.invalidate();

  assert.equal(f.requests.length, 1);
  assert.equal(f.clock.pending(), 1);

  await f.clock.advance(1);

  assert.equal(f.requests.length, 2);
  assert.equal(f.clock.pending(), 1);

  await f.clock.advance(INTERVAL);

  assert.equal(f.requests.length, 3);

  f.refresh.stop();
});

test('in-flight invalidation suppresses obsolete snapshot', async () => {
  const first = deferred();
  let calls = 0;

  const f = fixture(() =>
    ++calls === 1 ? first.promise : Promise.resolve(4)
  );

  f.refresh.setActive(true);
  await f.clock.advance(INITIAL);

  f.refresh.invalidate();
  f.refresh.invalidate();

  await f.clock.advance(INTERVAL);

  assert.equal(f.requests.length, 1);

  first.resolve(99);
  await settle();

  assert.deepEqual(f.results, []);

  await f.clock.advance(INVALIDATION);

  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.results, [4]);

  f.refresh.stop();
});

test('invalidation supersedes an obsolete request failure', async () => {
  const first = deferred();
  let calls = 0;

  const f = fixture(() =>
    ++calls === 1 ? first.promise : Promise.resolve(2)
  );

  f.refresh.setActive(true);
  await f.clock.advance(INITIAL);

  f.refresh.invalidate();

  first.reject(new Error('Obsolete failure'));
  await settle();

  assert.equal(f.errors(), 0);

  await f.clock.advance(INVALIDATION);

  assert.deepEqual(f.results, [2]);

  f.refresh.stop();
});

test('hidden invalidation causes no background requests', async () => {
  const f = fixture();

  f.refresh.setActive(true);
  await f.clock.advance(INITIAL);

  f.refresh.setActive(false);
  f.refresh.invalidate();

  await f.clock.advance(INTERVAL * 2);

  assert.equal(f.requests.length, 1);
  assert.equal(f.clock.pending(), 0);

  f.refresh.setActive(true);
  await f.clock.advance(0);

  assert.equal(f.requests.length, 2);

  f.refresh.stop();
});

test('stopping cancels scheduled invalidation', async () => {
  const f = fixture();

  f.refresh.setActive(true);
  await f.clock.advance(INITIAL);

  f.refresh.invalidate();
  f.refresh.stop();
  f.refresh.invalidate();

  await f.clock.advance(INTERVAL * 2);

  assert.equal(f.requests.length, 1);
  assert.equal(f.clock.pending(), 0);
});
