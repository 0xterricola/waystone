import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/cartridges/historyBudget.ts', import.meta.url),
  'utf8'
);

const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext
  }
});

const {
  HISTORY_LIMITS,
  planHistoryJobs,
  loadBoundedHistory
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const large = {
  format: 'caster-list',
  version: 1,
  name: 'Large cartridge',
  network: 'combined',
  accounts: Array.from({ length: 1000 }, (_, i) => i + 1)
};

function merge(lists) {
  const unique = new Map();

  for (const { casts } of lists) {
    for (const cast of casts) {
      unique.set(cast.hash, cast);
    }
  }

  return [...unique.values()].sort((a, b) => b.ts - a.ts);
}

function makeCasts(network, fid, count = 20) {
  return Array.from({ length: count }, (_, i) => ({
    network,
    fid,
    hash: `${network}:${fid}:${i}`,
    ts: fid * 1000 + i,
    text: '',
    embeds: [],
    mentions: [],
    mentionsPositions: []
  }));
}

test('large cartridge cannot exceed request budget', () => {
  const jobs = planHistoryJobs(large);

  assert.equal(jobs.length, 160);
  assert.equal(large.accounts.length, 1000);
});

test('duplicate accounts do not duplicate requests', () => {
  const jobs = planHistoryJobs({
    ...large,
    accounts: [42, 42, 42]
  });

  assert.equal(jobs.length, 2);
});

test('Hypersnap-only accounts avoid Farcaster requests', () => {
  const jobs = planHistoryJobs({
    ...large,
    accounts: [4294967297]
  });

  assert.deepEqual(jobs, [
    { network: 'hypersnap', fid: 4294967297 }
  ]);
});

test('concurrency and retained history remain bounded', async () => {
  let active = 0;
  let peak = 0;
  let requests = 0;
  let final;

  const controller = new AbortController();

  await loadBoundedHistory(
    large,
    controller.signal,
    async (network, fid, pageSize, signal) => {
      assert.equal(pageSize, 20);
      assert.equal(signal, controller.signal);

      requests++;
      active++;
      peak = Math.max(peak, active);

      await Promise.resolve();

      active--;
      return makeCasts(network, fid, 100);
    },
    merge,
    history => {
      assert.ok(history.casts.length <= HISTORY_LIMITS.retained);
      final = history;
    }
  );

  assert.equal(requests, 160);
  assert.equal(peak, 4);
  assert.equal(active, 0);
  assert.equal(final.casts.length, 1000);
  assert.equal(final.loading, false);
  assert.equal(final.failures, 0);
});

test('oversized response is capped at requested page size', async () => {
  let final;

  await loadBoundedHistory(
    {
      ...large,
      network: 'farcaster',
      accounts: [42]
    },
    new AbortController().signal,
    async (network, fid) => makeCasts(network, fid, 500),
    merge,
    history => { final = history; }
  );

  assert.equal(final.casts.length, 20);
});

test('foreign account and network results are rejected', async () => {
  let final;

  await loadBoundedHistory(
    {
      ...large,
      network: 'farcaster',
      accounts: [42]
    },
    new AbortController().signal,
    async () => [
      ...makeCasts('farcaster', 42, 1),
      ...makeCasts('farcaster', 999, 1),
      ...makeCasts('hypersnap', 42, 1)
    ],
    merge,
    history => { final = history; }
  );

  assert.equal(final.casts.length, 1);
  assert.equal(final.casts[0].fid, 42);
  assert.equal(final.casts[0].network, 'farcaster');
});

test('pre-aborted history starts no requests', async () => {
  const controller = new AbortController();
  controller.abort();

  let requests = 0;
  let publications = 0;

  await loadBoundedHistory(
    large,
    controller.signal,
    async () => {
      requests++;
      return [];
    },
    merge,
    () => publications++
  );

  assert.equal(requests, 0);
  assert.equal(publications, 0);
});

test('cancellation stops active batch and future jobs', async () => {
  const controller = new AbortController();

  let started = 0;
  let cancelled = 0;
  let publications = 0;

  const loading = loadBoundedHistory(
    large,
    controller.signal,
    (_network, _fid, _size, signal) => {
      started++;

      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => {
          cancelled++;
          reject(signal.reason);
        }, { once: true });
      });
    },
    merge,
    () => publications++
  );

  assert.equal(started, 4);

  controller.abort();
  await loading;

  assert.equal(started, 4);
  assert.equal(cancelled, 4);
  assert.equal(publications, 0);
});

test('request failures do not prevent completion', async () => {
  let final;

  await loadBoundedHistory(
    {
      ...large,
      network: 'farcaster',
      accounts: [1, 2]
    },
    new AbortController().signal,
    async (network, fid) => {
      if (fid === 1) throw new Error('Unavailable');
      return makeCasts(network, fid, 1);
    },
    merge,
    history => { final = history; }
  );

  assert.equal(final.failures, 1);
  assert.equal(final.casts.length, 1);
  assert.equal(final.loading, false);
});
