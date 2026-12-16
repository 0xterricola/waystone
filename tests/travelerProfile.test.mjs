import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  entryPoints: ['src/tavern/travelerProfile.ts'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
  logLevel: 'silent'
});

const {
  parseTravelerProfile,
  createTravelerProfileCache,
  TRAVELER_PROFILE_TTL,
  TRAVELER_PROFILE_FAILURE_TTL
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const fc = { network: 'farcaster', fid: '21024' };
const hs = { network: 'hypersnap', fid: '21024' };

function message(type, value, fid = 21024) {
  return {
    data: {
      fid,
      userDataBody: {
        type: `USER_DATA_TYPE_${type}`,
        value
      }
    }
  };
}

test('Profile binds metadata to exact network and FID', () => {
  const payload = {
    messages: [
      message('USERNAME', 'traveler'),
      message('DISPLAY', 'Traveler'),
      message('PFP', 'https://example.com/avatar.png'),
      message('DISPLAY', 'Impostor', 21025)
    ]
  };

  const profile = parseTravelerProfile(fc, payload);

  assert.equal(profile.identity, 'farcaster:21024');
  assert.equal(profile.username, 'traveler');
  assert.equal(profile.display, 'Traveler');
  assert.equal(profile.pfp, 'https://example.com/avatar.png');
  assert.equal(Object.isFrozen(profile), true);

  assert.equal(
    parseTravelerProfile(hs, payload).identity,
    'hypersnap:21024'
  );
});

test('Malformed and foreign metadata is rejected', () => {
  for (const payload of [
    null,
    {},
    { messages: 'invalid' },
    { messages: [message('USERNAME', 'foreign', 42)] },
    { messages: Array(129).fill(null) },
    { messages: [null, {}, { data: null }] }
  ]) {
    assert.equal(parseTravelerProfile(fc, payload), null);
  }
});

test('Unsafe display names and avatar schemes are rejected', () => {
  for (const value of [
    'javascript:alert(1)',
    'data:image/png;base64,AA',
    'http://example.com/image.png',
    'https://user:password@example.com/image.png'
  ]) {
    assert.equal(
      parseTravelerProfile(fc, {
        messages: [message('PFP', value)]
      }),
      null
    );
  }

  for (const value of [
    'a\\u202eb',
    'a\\n b',
    'x'.repeat(129),
    '',
    '   '
  ]) {
    const decoded = value
      .replace('\\u202e', '\u202e')
      .replace('\\n', '\n');

    assert.equal(
      parseTravelerProfile(fc, {
        messages: [message('DISPLAY', decoded)]
      }),
      null
    );
  }
});

test('Unsafe numeric FIDs never resolve metadata', async () => {
  let calls = 0;

  const cache = createTravelerProfileCache(async () => {
    calls++;
    return null;
  });

  const account = {
    network: 'hypersnap',
    fid: '18446744073709551615'
  };

  assert.equal(await cache.read(account), null);
  assert.equal(calls, 0);
  cache.close();
});

test('Cache never shares profiles across networks', async () => {
  let calls = 0;

  const cache = createTravelerProfileCache(async account => {
    calls++;

    return {
      identity: `${account.network}:${account.fid}`,
      display: account.network
    };
  });

  const [a, b] = await Promise.all([
    cache.read(fc),
    cache.read(hs)
  ]);

  assert.equal(a.display, 'farcaster');
  assert.equal(b.display, 'hypersnap');
  assert.equal(calls, 2);

  await cache.read(fc);
  assert.equal(calls, 2);

  cache.close();
});

test('Cache deduplicates in-flight requests and expires results', async () => {
  let now = 1000000;
  let calls = 0;

  const cache = createTravelerProfileCache(
    async account => {
      calls++;
      return {
        identity: `${account.network}:${account.fid}`
      };
    },
    () => now
  );

  await Promise.all([
    cache.read(fc),
    cache.read(fc),
    cache.read(fc)
  ]);

  assert.equal(calls, 1);

  now += TRAVELER_PROFILE_TTL;

  await cache.read(fc);
  assert.equal(calls, 2);

  cache.close();
});

test('Failed lookups are negatively cached', async () => {
  let now = 1000000;
  let calls = 0;

  const cache = createTravelerProfileCache(
    async () => {
      calls++;
      throw Error('Unavailable');
    },
    () => now
  );

  assert.equal(await cache.read(fc), null);
  assert.equal(await cache.read(fc), null);
  assert.equal(calls, 1);

  now += TRAVELER_PROFILE_FAILURE_TTL;

  await cache.read(fc);
  assert.equal(calls, 2);

  cache.close();
});

test('Cache rejects mismatched loader identity', async () => {
  const cache = createTravelerProfileCache(async () => ({
    identity: 'hypersnap:21024',
    display: 'Wrong network'
  }));

  assert.equal(await cache.read(fc), null);
  cache.close();
});

test('Cache bounds concurrent lookups without unbounded queues', async () => {
  let calls = 0;
  let release;

  const gate = new Promise(resolve => {
    release = resolve;
  });

  const cache = createTravelerProfileCache(async account => {
    calls++;
    await gate;

    return {
      identity: `${account.network}:${account.fid}`
    };
  });

  const requests = Array.from(
    { length: 4 },
    (_, i) => cache.read({
      network: 'farcaster',
      fid: String(i + 1)
    })
  );

  assert.equal(await cache.read(fc), null);
  assert.equal(calls, 4);

  release();
  await Promise.all(requests);

  assert.notEqual(await cache.read(fc), null);

  cache.close();
});

test('Closed cache rejects late results and future lookups', async () => {
  let release;
  let started;

  const gate = new Promise(resolve => {
    release = resolve;
  });

  const ready = new Promise(resolve => {
    started = resolve;
  });

  const cache = createTravelerProfileCache(async (account, signal) => {
    started();
    await gate;

    assert.equal(signal.aborted, true);

    return {
      identity: `${account.network}:${account.fid}`
    };
  });

  const pending = cache.read(fc);

  await ready;

  cache.close();
  release();

  assert.equal(await pending, null);
  assert.equal(await cache.read(fc), null);
});

test('Profile cache evicts completed entries at its capacity', async () => {
  let calls = 0;

  const cache = createTravelerProfileCache(async account => {
    calls++;

    return Object.freeze({
      identity: `${account.network}:${account.fid}`
    });
  });

  for (let fid = 1; fid <= 256; fid++) {
    await cache.read({
      network: 'farcaster',
      fid: String(fid)
    });
  }

  assert.equal(calls, 256);

  await cache.read({
    network: 'farcaster',
    fid: '256'
  });

  assert.equal(calls, 256);

  await cache.read({
    network: 'farcaster',
    fid: '257'
  });

  assert.equal(calls, 257);

  await cache.read({
    network: 'farcaster',
    fid: '1'
  });

  assert.equal(calls, 258);

  cache.close();
});
