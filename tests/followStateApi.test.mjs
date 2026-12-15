import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const compiled = await build({
  entryPoints: [
    fileURLToPath(new URL(
      '../src/protocol/reactionStateApi.ts',
      import.meta.url
    ))
  ],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
  logLevel: 'silent'
});

const {
  parseActiveFollow,
  parseFollowAbsence,
  requireFollowAgreement,
  createReactionStateApi
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text).toString('base64')
);

const actor = '6833';
const target = '2';

function active() {
  return {
    data: {
      type: 'MESSAGE_TYPE_LINK_ADD',
      fid: 6833,
      timestamp: 61144470,
      network: 'FARCASTER_NETWORK_MAINNET',
      linkBody: {
        type: 'follow',
        displayTimestamp: null,
        targetFid: 2
      }
    },
    hash: '0x58c23eaf4f6e597bf3af44303a041afe9732971b',
    hashScheme: 'HASH_SCHEME_BLAKE3',
    signature: 'sMypYEMqSyYgT4plbrjt2ynrcDEf39TZHlpWSazSGyi9FeC/qejNaBfHiwiWXmBkyUtD5V0Tu57ggwWkgJnfCA==',
    signatureScheme: 'SIGNATURE_SCHEME_ED25519',
    signer: '0x0852c07b5695ff94138b025e3f9b4788e06133f04e254f0ea0eb85a06e999cdd'
  };
}

function absent() {
  return {
    error: 'Failed to get link',
    error_detail:
      'status: NotFound, message: "cast not found", details: [], metadata: MetadataMap { headers: {} }'
  };
}

function response(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json'
    }
  });
}

function signal() {
  return new AbortController().signal;
}

test('historical active relationship parses exactly', () => {
  const fixture = active();

  assert.deepEqual(
    parseActiveFollow(fixture, actor, target),
    {
      following: true,
      hash: fixture.hash,
      signer: fixture.signer,
      timestamp: fixture.data.timestamp,
      displayTimestamp: null,
      signature: fixture.signature
    }
  );
});

test('canonical string response FIDs are accepted', () => {
  const fixture = active();

  fixture.data.fid = actor;
  fixture.data.linkBody.targetFid = target;

  assert.equal(
    parseActiveFollow(fixture, actor, target).following,
    true
  );
});

test('native and maximum uint64 FIDs preserve exact precision', () => {
  const fixture = active();

  fixture.data.fid = '4294967354';
  fixture.data.linkBody.targetFid =
    '18446744073709551615';

  assert.equal(
    parseActiveFollow(
      fixture,
      '4294967354',
      '18446744073709551615'
    ).following,
    true
  );
});

test('optional display timestamp is preserved', () => {
  const fixture = active();

  fixture.data.linkBody.displayTimestamp = 123;

  assert.equal(
    parseActiveFollow(fixture, actor, target)
      .displayTimestamp,
    123
  );

  delete fixture.data.linkBody.displayTimestamp;

  assert.equal(
    parseActiveFollow(fixture, actor, target)
      .displayTimestamp,
    null
  );
});

for (const [name, mutate] of [
  ['wrong actor', p => p.data.fid = 3],
  ['wrong target', p => p.data.linkBody.targetFid = 3],
  ['unsafe actor', p => p.data.fid = 9007199254740992],
  ['unsafe target', p => p.data.linkBody.targetFid = 9007199254740992],
  ['noncanonical actor', p => p.data.fid = '06833'],
  ['noncanonical target', p => p.data.linkBody.targetFid = '02'],
  ['remove message', p => p.data.type = 'MESSAGE_TYPE_LINK_REMOVE'],
  ['wrong network', p => p.data.network = 'FARCASTER_NETWORK_TESTNET'],
  ['wrong link type', p => p.data.linkBody.type = 'block'],
  ['missing link body', p => delete p.data.linkBody],
  ['wrong hash scheme', p => p.hashScheme = 'HASH_SCHEME_NONE'],
  ['wrong signature scheme', p => p.signatureScheme = 'SIGNATURE_SCHEME_EIP712'],
  ['malformed hash', p => p.hash = '0x1234'],
  ['malformed signer', p => p.signer = '0x1234'],
  ['malformed signature', p => p.signature = 'invalid'],
  ['zero timestamp', p => p.data.timestamp = 0],
  ['fractional timestamp', p => p.data.timestamp = 1.5],
  ['overflow timestamp', p => p.data.timestamp = 4294967296],
  ['string timestamp', p => p.data.timestamp = '123'],
  ['invalid display timestamp', p => p.data.linkBody.displayTimestamp = -1]
]) {
  test(`rejects ${name}`, () => {
    const fixture = active();
    mutate(fixture);

    assert.throws(() =>
      parseActiveFollow(fixture, actor, target)
    );
  });
}

test('exact observed absence response is accepted', () => {
  assert.deepEqual(
    parseFollowAbsence(absent()),
    { following: false }
  );
});

for (const [name, payload] of [
  ['empty response', {}],
  ['null response', null],
  ['generic not found', { error: 'Not found' }],
  ['wrong operation', {
    ...absent(),
    error: 'Failed to get reaction'
  }],
  ['internal error', {
    ...absent(),
    error_detail: 'status: Internal'
  }],
  ['incomplete error', {
    ...absent(),
    error_detail: 'status: NotFound'
  }],
  ['contradictory response', {
    ...absent(),
    data: active().data
  }]
]) {
  test(`rejects absence impostor: ${name}`, () => {
    assert.throws(() => parseFollowAbsence(payload));
  });
}

test('matching active states agree', () => {
  const left = parseActiveFollow(active(), actor, target);
  const right = parseActiveFollow(active(), actor, target);

  assert.deepEqual(
    requireFollowAgreement(left, right),
    left
  );
});

test('matching absence states agree', () => {
  assert.deepEqual(
    requireFollowAgreement(
      { following: false },
      { following: false }
    ),
    { following: false }
  );
});

test('active and absent states conflict', () => {
  assert.throws(() =>
    requireFollowAgreement(
      parseActiveFollow(active(), actor, target),
      { following: false }
    )
  );
});

for (const [field, value] of [
  ['hash', '0x' + 'ff'.repeat(20)],
  ['signer', '0x' + 'ff'.repeat(32)],
  ['timestamp', 61144471],
  ['displayTimestamp', 123],
  ['signature', Buffer.alloc(64, 7).toString('base64')]
]) {
  test(`conflicting active ${field} is rejected`, () => {
    const left = parseActiveFollow(active(), actor, target);

    assert.throws(() =>
      requireFollowAgreement(left, {
        ...left,
        [field]: value
      })
    );
  });
}

test('transport queries both fixed Hypersnap nodes', async () => {
  const calls = [];

  const api = createReactionStateApi(async (url, init) => {
    calls.push({ url: new URL(url), init });

    return response(active());
  });

  const result = await api.getFollow(
    actor, target, signal()
  );

  assert.equal(result.following, true);
  assert.equal(calls.length, 2);

  assert.deepEqual(
    calls.map(call => call.url.origin).sort(),
    [
      'https://haatz.quilibrium.com',
      'https://hypersnap.imgnai.com'
    ]
  );

  for (const { url, init } of calls) {
    assert.equal(url.pathname, '/v1/linkById');
    assert.equal(url.searchParams.get('fid'), actor);
    assert.equal(url.searchParams.get('target_fid'), target);
    assert.equal(url.searchParams.get('link_type'), 'follow');

    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.referrerPolicy, 'no-referrer');
  }
});

test('transport preserves uint64 query parameters', async () => {
  const account = '18446744073709551615';
  const recipient = '4294967354';

  const api = createReactionStateApi(async url => {
    const query = new URL(url).searchParams;

    assert.equal(query.get('fid'), account);
    assert.equal(query.get('target_fid'), recipient);

    const fixture = active();
    fixture.data.fid = account;
    fixture.data.linkBody.targetFid = recipient;

    return response(fixture);
  });

  assert.equal(
    (await api.getFollow(
      account, recipient, signal()
    )).following,
    true
  );
});

test('matching HTTP 400 absence is accepted', async () => {
  const api = createReactionStateApi(async () =>
    response(absent(), 400)
  );

  assert.deepEqual(
    await api.getFollow(actor, target, signal()),
    { following: false }
  );
});

test('one absent node cannot override an active node', async () => {
  const api = createReactionStateApi(async url =>
    String(url).includes('haatz.quilibrium.com')
      ? response(active())
      : response(absent(), 400)
  );

  await assert.rejects(
    api.getFollow(actor, target, signal()),
    /Conflicting relationship state/
  );
});

for (const status of [201, 401, 403, 404, 429, 500, 503]) {
  test(`HTTP ${status} is not absence evidence`, async () => {
    const api = createReactionStateApi(async () =>
      response(absent(), status)
    );

    await assert.rejects(
      api.getFollow(actor, target, signal())
    );
  });
}

test('HTTP 200 absence envelope is rejected', async () => {
  const api = createReactionStateApi(async () =>
    response(absent())
  );

  await assert.rejects(
    api.getFollow(actor, target, signal())
  );
});

test('unrecognized HTTP 400 is rejected', async () => {
  const api = createReactionStateApi(async () =>
    response({ error: 'Bad request' }, 400)
  );

  await assert.rejects(
    api.getFollow(actor, target, signal())
  );
});

test('transport failure cannot imply absence', async () => {
  const api = createReactionStateApi(async () => {
    throw new Error('Network unavailable');
  });

  await assert.rejects(
    api.getFollow(actor, target, signal()),
    /Network unavailable/
  );
});

test('malformed JSON cannot imply absence', async () => {
  const api = createReactionStateApi(async () =>
    new Response('not json', {
      status: 400,
      headers: {
        'Content-Type': 'application/json'
      }
    })
  );

  await assert.rejects(
    api.getFollow(actor, target, signal())
  );
});

test('invalid identities fail before network requests', async () => {
  let calls = 0;

  const api = createReactionStateApi(async () => {
    calls++;
    return response(active());
  });

  for (const value of [
    '', '0', '01', '-1', '1e3',
    '18446744073709551616',
    2, null, undefined
  ]) {
    await assert.rejects(
      api.getFollow(value, target, signal())
    );

    await assert.rejects(
      api.getFollow(actor, value, signal())
    );
  }

  assert.equal(calls, 0);
});

test('pre-aborted lookup performs no network requests', async () => {
  const controller = new AbortController();
  controller.abort();

  let calls = 0;

  const api = createReactionStateApi(async () => {
    calls++;
    return response(active());
  });

  await assert.rejects(
    api.getFollow(actor, target, controller.signal)
  );

  assert.equal(calls, 0);
});

test('aborted lookup cannot return confirmed state', async () => {
  const controller = new AbortController();

  const api = createReactionStateApi(async () => {
    controller.abort();
    return response(active());
  });

  await assert.rejects(
    api.getFollow(actor, target, controller.signal)
  );
});
