import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const { outputText } = ts.transpileModule(
  readFileSync(
    new URL('../src/protocol/profileCardCache.ts', import.meta.url),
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
  createProfileCardCache,
  PROFILE_CARD_TTL,
  PROFILE_CARD_LIMIT
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

function fixture() {
  let now = 1000;
  let calls = 0;

  const cache = createProfileCardCache(
    async fid => ({ fid, revision: ++calls }),
    () => now
  );

  return {
    cache,
    get calls() { return calls; },
    advance(ms) { now += ms; }
  };
}

test('concurrent profile reads share one request', async () => {
  const f = fixture();

  const first = f.cache.read(1);
  const second = f.cache.read(1);

  assert.equal(first, second);
  assert.deepEqual(await first, await second);
  assert.equal(f.calls, 1);
});

test('profile snapshots expire after successful discovery', async () => {
  const f = fixture();

  const first = await f.cache.read(1);

  f.advance(PROFILE_CARD_TTL - 1);

  assert.equal(await f.cache.read(1), first);

  f.advance(1);

  const fresh = await f.cache.read(1);

  assert.notEqual(fresh, first);
  assert.equal(fresh.revision, 2);
});

test('failed profile requests are not permanently cached', async () => {
  let calls = 0;

  const cache = createProfileCardCache(async () => {
    if (++calls === 1) throw new Error('Unavailable');

    return { followers: 5 };
  });

  assert.equal(await cache.read(1), null);
  assert.deepEqual(
    await cache.read(1),
    { followers: 5 }
  );
});

test('unknown profile responses are retryable', async () => {
  let calls = 0;

  const cache = createProfileCardCache(async () =>
    ++calls === 1 ? null : { following: 0 }
  );

  assert.equal(await cache.read(1), null);

  assert.deepEqual(
    await cache.read(1),
    { following: 0 }
  );
});

test('invalidation refreshes only participating accounts', async () => {
  const f = fixture();

  const actor = await f.cache.read(1);
  const target = await f.cache.read(2);
  const unrelated = await f.cache.read(3);

  f.cache.invalidate('1', '2');

  assert.notEqual(await f.cache.read(1), actor);
  assert.notEqual(await f.cache.read(2), target);
  assert.equal(await f.cache.read(3), unrelated);
  assert.equal(f.calls, 5);
});

test('obsolete pending result cannot overwrite fresh statistics', async () => {
  const pending = [];

  const cache = createProfileCardCache(
    () => new Promise(resolve => pending.push(resolve))
  );

  const old = cache.read(1);
  await Promise.resolve();

  cache.invalidate(1);

  const fresh = cache.read(1);
  await Promise.resolve();

  pending[1]({ followers: 20 });

  const result = await fresh;

  pending[0]({ followers: 10 });

  assert.equal(await old, null);
  assert.equal(await cache.read(1), result);
});

test('obsolete failure cannot evict newer statistics', async () => {
  const pending = [];

  const cache = createProfileCardCache(
    () => new Promise((resolve, reject) =>
      pending.push({ resolve, reject })
    )
  );

  const old = cache.read(1);
  await Promise.resolve();

  cache.invalidate(1);

  const fresh = cache.read(1);
  await Promise.resolve();

  pending[1].resolve({ followers: 12 });

  const result = await fresh;

  pending[0].reject(new Error('Old failure'));

  assert.equal(await old, null);
  assert.equal(await cache.read(1), result);
});

test('cache retains recently accessed entries within its bound', async () => {
  const f = fixture();

  for (let fid = 1; fid <= PROFILE_CARD_LIMIT; fid++) {
    await f.cache.read(fid);
  }

  const retained = await f.cache.read(1);

  await f.cache.read(PROFILE_CARD_LIMIT + 1);

  assert.equal(await f.cache.read(1), retained);

  const before = f.calls;
  await f.cache.read(2);

  assert.equal(f.calls, before + 1);
});

test('invalidation deduplicates accounts and isolates subscribers', () => {
  const f = fixture();
  const events = [];

  f.cache.subscribe(1, () => {
    throw new Error('Observer failure');
  });

  const callback = () => events.push(1);

  const unsubscribe = f.cache.subscribe(1, callback);
  f.cache.subscribe(1, callback);
  f.cache.subscribe(2, () => events.push(2));
  f.cache.subscribe(3, () => events.push(3));

  f.cache.invalidate('1', 1, '2');

  assert.deepEqual(events, [1, 1, 2]);

  unsubscribe();

  f.cache.invalidate(1);

  assert.deepEqual(events, [1, 1, 2, 1]);
});

test('invalid FIDs do not trigger reads or unrelated invalidation', async () => {
  const f = fixture();

  const first = await f.cache.read(1);

  for (const fid of [
    0, -1, 1.5, NaN, Infinity,
    Number.MAX_SAFE_INTEGER + 1
  ]) {
    assert.equal(await f.cache.read(fid), null);
  }

  f.cache.invalidate(
    '01', '1e0', ' 1',
    '18446744073709551615',
    null, undefined
  );

  assert.equal(await f.cache.read(1), first);
  assert.equal(f.calls, 1);
});

test('native Hypersnap profile identities remain exact', async () => {
  const f = fixture();
  const fid = 4294967354;

  const first = await f.cache.read(fid);

  assert.equal(first.fid, fid);

  f.cache.invalidate(String(fid));

  assert.notEqual(await f.cache.read(fid), first);
});
