import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function compile(path, imports = {}) {
  let { outputText } = ts.transpileModule(
    readFileSync(new URL(path, import.meta.url), 'utf8'),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext
      }
    }
  );

  for (const [name, url] of Object.entries(imports)) {
    outputText = outputText.replaceAll(
      "'" + name + "'", JSON.stringify(url)
    ).replaceAll(
      '"' + name + '"', JSON.stringify(url)
    );
  }

  return 'data:text/javascript;base64,' +
    Buffer.from(outputText).toString('base64');
}

const identity = compile('../src/auth/identity.ts');

const registry = compile(
  '../src/auth/hypersnapRegistry.ts',
  { './identity': identity }
);

const {
  createFarcasterStateApi,
  createReactionStateApi, parseConfirmedOriginalCast, parseConfirmedCastRemoval
} = await import(
  compile('../src/protocol/reactionStateApi.ts', {
    '../auth/identity': identity,
    '../auth/hypersnapRegistry': registry
  })
);

const ACTOR = '21024';

const TARGET = {
  fid: '4167',
  hash: '0xd7d795e53fabf9c76be5c7c04ea291ffff3b2476'
};

const HASH =
  '0x3f502e6058c38ffa03b5039fbef191dc4474ee9b';

const SIGNER = '0x' + 'ab'.repeat(32);
const NETWORK = 'FARCASTER_NETWORK_MAINNET';

const missing = {
  error: 'Failed to get reaction',
  error_detail:
    'status: NotFound, message: "cast not found", ' +
    'details: [], metadata: MetadataMap { headers: {} }'
};

const signal = () => new AbortController().signal;

const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status });

function cast(target = TARGET) {
  return {
    hash: target.hash,
    data: {
      fid: target.fid,
      type: 'MESSAGE_TYPE_CAST_ADD',
      network: NETWORK
    }
  };
}

function reaction(actor = ACTOR, target = TARGET) {
  return {
    hash: HASH,
    signer: SIGNER,
    hashScheme: 'HASH_SCHEME_BLAKE3',
    signatureScheme: 'SIGNATURE_SCHEME_ED25519',
    data: {
      fid: actor,
      type: 'MESSAGE_TYPE_REACTION_ADD',
      network: NETWORK,
      timestamp: 155429715,
      reactionBody: {
        type: 'REACTION_TYPE_LIKE',
        targetCastId: { ...target }
      }
    }
  };
}

function fixture({
  target = TARGET,
  actor = ACTOR,
  castResponse = () => json(cast(target)),
  reactionResponse = () => json(reaction(actor, target))
} = {}) {
  const calls = [];

  const api = createReactionStateApi(async (url, init) => {
    calls.push({ url, init });

    const parsed = new URL(url);

    if (parsed.pathname === '/v1/castById') {
      return castResponse(parsed);
    }

    assert.equal(parsed.pathname, '/v1/reactionById');

    return reactionResponse(parsed);
  });

  return { api, calls };
}

test('active like requires agreement across both nodes', async () => {
  const { api, calls } = fixture();

  assert.deepEqual(
    await api.getLike(ACTOR, TARGET, signal()),
    {
      liked: true,
      hash: HASH,
      signer: SIGNER,
      timestamp: 155429715
    }
  );

  assert.equal(calls.length, 4);

  for (const call of calls.slice(2)) {
    const url = new URL(call.url);

    assert.equal(url.searchParams.get('fid'), ACTOR);
    assert.equal(url.searchParams.get('reaction_type'), 'Like');
    assert.equal(url.searchParams.get('target_fid'), TARGET.fid);
    assert.equal(url.searchParams.get('target_hash'), TARGET.hash);
  }

  for (const { init } of calls) {
    assert.equal(init.method, 'GET');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.referrerPolicy, 'no-referrer');
  }
});

test('explicit absence on both nodes establishes unliked state', async () => {
  const { api } = fixture({
    reactionResponse: () => json(missing, 400)
  });

  assert.deepEqual(
    await api.getLike(ACTOR, TARGET, signal()),
    { liked: false }
  );
});

test('missing target prevents reaction-state lookup', async () => {
  const { api, calls } = fixture({
    castResponse: () => json(missing, 400)
  });

  await assert.rejects(
    api.getLike(ACTOR, TARGET, signal()),
    /HTTP 400/
  );

  assert.equal(calls.length, 2);
});

test('target identity substitution is rejected', async () => {
  const { api } = fixture({
    castResponse: () => json(cast({
      ...TARGET, fid: '42'
    }))
  });

  await assert.rejects(
    api.getLike(ACTOR, TARGET, signal()),
    /target mismatch/
  );
});

test('disagreement between active and absent is rejected', async () => {
  const { api } = fixture({
    reactionResponse: url =>
      url.hostname.includes('haatz')
        ? json(reaction())
        : json(missing, 400)
  });

  await assert.rejects(
    api.getLike(ACTOR, TARGET, signal()),
    /Conflicting reaction state/
  );
});

test('different active reaction hashes are rejected', async () => {
  const { api } = fixture({
    reactionResponse: url => {
      const value = reaction();

      if (url.hostname.includes('imgnai')) {
        value.hash = '0x' + 'cd'.repeat(20);
      }

      return json(value);
    }
  });

  await assert.rejects(
    api.getLike(ACTOR, TARGET, signal()),
    /Conflicting reaction state/
  );
});

test('reaction actor substitution is rejected', async () => {
  const { api } = fixture({
    reactionResponse: () => json(reaction('42'))
  });

  await assert.rejects(
    api.getLike(ACTOR, TARGET, signal()),
    /Active reaction mismatch/
  );
});

test('reaction target substitution is rejected', async () => {
  const { api } = fixture({
    reactionResponse: () => json(reaction(ACTOR, {
      ...TARGET, hash: '0x' + 'cd'.repeat(20)
    }))
  });

  await assert.rejects(
    api.getLike(ACTOR, TARGET, signal()),
    /Active reaction mismatch/
  );
});

test('recasts cannot masquerade as likes', async () => {
  const { api } = fixture({
    reactionResponse: () => {
      const value = reaction();
      value.data.reactionBody.type = 'REACTION_TYPE_RECAST';
      return json(value);
    }
  });

  await assert.rejects(
    api.getLike(ACTOR, TARGET, signal()),
    /Active reaction mismatch/
  );
});

test('foreign network reactions are rejected', async () => {
  const { api } = fixture({
    reactionResponse: () => {
      const value = reaction();
      value.data.network = 'FARCASTER_NETWORK_TESTNET';
      return json(value);
    }
  });

  await assert.rejects(
    api.getLike(ACTOR, TARGET, signal()),
    /Active reaction mismatch/
  );
});

test('generic HTTP errors cannot establish absence', async () => {
  for (const status of [400, 404, 429, 500, 503]) {
    const { api } = fixture({
      reactionResponse: () =>
        json({ error: 'Unavailable' }, status)
    });

    await assert.rejects(
      api.getLike(ACTOR, TARGET, signal())
    );
  }
});

test('successful null cannot establish absence', async () => {
  const { api } = fixture({
    reactionResponse: () => json(null)
  });

  await assert.rejects(
    api.getLike(ACTOR, TARGET, signal()),
    /Invalid reaction response/
  );
});

test('invalid timestamps fail closed', async () => {
  for (const timestamp of [0, -1, 1.5, '42', 4294967296]) {
    const { api } = fixture({
      reactionResponse: () => {
        const value = reaction();
        value.data.timestamp = timestamp;
        return json(value);
      }
    });

    await assert.rejects(
      api.getLike(ACTOR, TARGET, signal()),
      /Invalid reaction timestamp/
    );
  }
});

test('uint64 identifiers retain exact precision', async () => {
  const actor = '18446744073709551615';

  const target = {
    ...TARGET, fid: '4294967296'
  };

  const { api, calls } = fixture({ actor, target });

  assert.equal(
    (await api.getLike(actor, target, signal())).liked,
    true
  );

  for (const { url } of calls.slice(2)) {
    assert.equal(new URL(url).searchParams.get('fid'), actor);
  }
});

test('unsafe numeric response FIDs are rejected', async () => {
  const { api } = fixture({
    reactionResponse: () =>
      json(reaction(Number.MAX_SAFE_INTEGER + 1))
  });

  await assert.rejects(
    api.getLike(ACTOR, TARGET, signal()),
    /Unsafe numeric FID/
  );
});

test('invalid inputs perform no requests', async () => {
  const { api, calls } = fixture();

  await assert.rejects(
    api.getLike('42&fid=9', TARGET, signal())
  );

  await assert.rejects(
    api.getLike(ACTOR, {
      ...TARGET, hash: '0x1234'
    }, signal())
  );

  assert.equal(calls.length, 0);
});

test('pre-aborted lookup performs no requests', async () => {
  const { api, calls } = fixture();
  const controller = new AbortController();

  controller.abort();

  await assert.rejects(
    api.getLike(ACTOR, TARGET, controller.signal)
  );

  assert.equal(calls.length, 0);
});

test('oversized responses are rejected', async () => {
  const { api } = fixture({
    reactionResponse: () =>
      new Response('x'.repeat(65537))
  });

  await assert.rejects(
    api.getLike(ACTOR, TARGET, signal()),
    /too large/
  );
});

test('recast state uses its own query and response enum', async () => {
  const { api, calls } = fixture({
    reactionResponse: () => {
      const value = reaction();
      value.data.reactionBody.type = 'REACTION_TYPE_RECAST';
      return json(value);
    }
  });

  const state = await api.getReaction(
    ACTOR, TARGET, 'recast', signal()
  );

  assert.equal(state.liked, true);
  assert.equal(state.hash, HASH);

  for (const { url } of calls.slice(2)) {
    assert.equal(
      new URL(url).searchParams.get('reaction_type'),
      'Recast'
    );
  }
});

test('likes cannot masquerade as recasts', async () => {
  const { api } = fixture();

  await assert.rejects(
    api.getReaction(ACTOR, TARGET, 'recast', signal()),
    /Active reaction mismatch/
  );
});

test('dual-node recast absence is supported', async () => {
  const { api } = fixture({
    reactionResponse: () => json(missing, 400)
  });

  assert.deepEqual(
    await api.getReaction(
      ACTOR, TARGET, 'recast', signal()
    ),
    { liked: false }
  );
});

test('recast node disagreement fails closed', async () => {
  const { api } = fixture({
    reactionResponse: url => {
      const value = reaction();

      value.data.reactionBody.type =
        'REACTION_TYPE_RECAST';

      return url.hostname.includes('haatz')
        ? json(value)
        : json(missing, 400);
    }
  });

  await assert.rejects(
    api.getReaction(ACTOR, TARGET, 'recast', signal()),
    /Conflicting reaction state/
  );
});

test('invalid reaction kind performs no requests', async () => {
  const { api, calls } = fixture();

  await assert.rejects(
    api.getReaction(ACTOR, TARGET, 'reply', signal()),
    /Invalid reaction kind/
  );

  assert.equal(calls.length, 0);
});

const expectedReply = Object.freeze({
  fid: '21024',
  hash: '0x' + 'cd'.repeat(20),
  signer: '0x' + 'ef'.repeat(32),
  timestamp: 187602731,
  parent: {
    fid: '4167',
    hash: '0x' + 'ab'.repeat(20)
  },
  text: 'Waystone reply 👋'
});

function replyPayload() {
  return {
    hash: expectedReply.hash,
    signer: expectedReply.signer,
    hashScheme: 'HASH_SCHEME_BLAKE3',
    signatureScheme: 'SIGNATURE_SCHEME_ED25519',
    data: {
      type: 'MESSAGE_TYPE_CAST_ADD',
      network: 'FARCASTER_NETWORK_MAINNET',
      fid: 21024,
      timestamp: expectedReply.timestamp,
      castAddBody: {
        parentCastId: {
          fid: 4167,
          hash: expectedReply.parent.hash
        },
        parentUrl: null,
        text: expectedReply.text,
        type: 'CAST',
        mentions: [],
        mentionsPositions: [],
        embeds: [],
        embedsDeprecated: []
      }
    }
  };
}

function replyApi(mutate = () => {}) {
  const calls = [];

  const api = createReactionStateApi(async url => {
    calls.push(url);

    const payload = replyPayload();

    mutate(payload, url);

    return json(payload);
  });

  return { api, calls };
}

test('reply requires exact confirmation on both nodes', async () => {
  const { api, calls } = replyApi();

  assert.equal(
    await api.confirmReply(expectedReply, signal()),
    true
  );

  assert.equal(calls.length, 2);

  for (const url of calls) {
    const parsed = new URL(url);

    assert.equal(parsed.pathname, '/v1/castById');
    assert.equal(parsed.searchParams.get('fid'), expectedReply.fid);
    assert.equal(parsed.searchParams.get('hash'), expectedReply.hash);
  }
});

for (const [label, mutate] of [
  ['author', p => { p.data.fid = 1; }],
  ['hash', p => { p.hash = '0x' + '00'.repeat(20); }],
  ['signer', p => { p.signer = '0x' + '00'.repeat(32); }],
  ['timestamp', p => { p.data.timestamp++; }],
  ['network', p => { p.data.network = 'FARCASTER_NETWORK_TESTNET'; }],
  ['message type', p => { p.data.type = 'MESSAGE_TYPE_REACTION_ADD'; }],
  ['parent FID', p => { p.data.castAddBody.parentCastId.fid = 1; }],
  ['parent hash', p => { p.data.castAddBody.parentCastId.hash = '0x' + '00'.repeat(20); }],
  ['text', p => { p.data.castAddBody.text += ' '; }],
  ['parent URL', p => { p.data.castAddBody.parentUrl = 'https://example.com'; }],
  ['cast type', p => { p.data.castAddBody.type = 'LONG_CAST'; }],
  ['format version', p => { p.data.castAddBody.formatVersion = 1; }],
  ['metadata', p => { p.data.castAddBody.mentions = [1]; }]
]) {
  test(`reply rejects substituted ${label} on either node`, async () => {
    const { api } = replyApi((payload, url) => {
      if (url.includes('haatz')) mutate(payload);
    });

    await assert.rejects(
      api.confirmReply(expectedReply, signal()),
      /Reply confirmation mismatch|Unexpected reply metadata/
    );
  });
}

test('unavailable node prevents reply confirmation', async () => {
  const api = createReactionStateApi(async url =>
    url.includes('haatz')
      ? json(replyPayload())
      : json({ error: 'Unavailable' }, 503)
  );

  await assert.rejects(
    api.confirmReply(expectedReply, signal()),
    /HTTP 503/
  );
});

test('pre-aborted reply confirmation performs no requests', async () => {
  const { api, calls } = replyApi();

  const controller = new AbortController();

  controller.abort();

  await assert.rejects(
    api.confirmReply(expectedReply, controller.signal)
  );

  assert.equal(calls.length, 0);
});

const a13Original = Object.freeze({
  fid: '21024',
  hash: '0x' + '91'.repeat(20),
  signer: '0x' + '92'.repeat(32),
  timestamp: 187602731,
  text: 'Waystone original 👋'
});

const a13Removal = Object.freeze({
  fid: a13Original.fid,
  hash: '0x' + '93'.repeat(20),
  signer: a13Original.signer,
  timestamp: a13Original.timestamp + 1,
  target: Object.freeze({
    fid: a13Original.fid,
    hash: a13Original.hash
  })
});

const a13Signal = () => new AbortController().signal;

function a13Json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });
}

function a13Message(expected, type, body) {
  return {
    hash: expected.hash,
    signer: expected.signer,
    hashScheme: 'HASH_SCHEME_BLAKE3',
    signatureScheme: 'SIGNATURE_SCHEME_ED25519',
    data: {
      fid: Number(expected.fid),
      timestamp: expected.timestamp,
      network: 'FARCASTER_NETWORK_MAINNET',
      type,
      ...body
    }
  };
}

function a13Cast() {
  return a13Message(
    a13Original,
    'MESSAGE_TYPE_CAST_ADD',
    { castAddBody: { text: a13Original.text } }
  );
}

function a13Remove() {
  return a13Message(
    a13Removal,
    'MESSAGE_TYPE_CAST_REMOVE',
    {
      castRemoveBody: {
        targetHash: Buffer.from(
          a13Removal.target.hash.slice(2), 'hex'
        ).toString('base64')
      }
    }
  );
}

function a13Absent() {
  return a13Json({
    error: 'Failed to get cast',
    error_detail:
      'status: NotFound, message: "cast not found", details: [], metadata: MetadataMap { headers: {} }'
  }, 400);
}

function a13RemovalTransport(url) {
  return url.includes('/v1/castsByFid?')
    ? a13Json({ messages: [a13Remove()] })
    : a13Absent();
}

test('A13 original cast requires exact dual-node confirmation', async () => {
  const calls = [];

  const api = createReactionStateApi(async url => {
    calls.push(url);
    return a13Json(a13Cast());
  });

  assert.equal(
    await api.confirmOriginalCast(a13Original, a13Signal()),
    true
  );

  assert.equal(calls.length, 2);
  assert.ok(calls.every(url =>
    url.includes('/v1/castById?fid=21024&hash=' + a13Original.hash)
  ));
});

for (const [name, mutate] of [
  ['author', m => { m.data.fid = 1; }],
  ['hash', m => { m.hash = '0x' + 'ff'.repeat(20); }],
  ['signer', m => { m.signer = '0x' + 'ff'.repeat(32); }],
  ['timestamp', m => { m.data.timestamp++; }],
  ['network', m => { m.data.network = 'FARCASTER_NETWORK_TESTNET'; }],
  ['message type', m => { m.data.type = 'MESSAGE_TYPE_CAST_REMOVE'; }],
  ['text', m => { m.data.castAddBody.text += '!'; }],
  ['parent', m => { m.data.castAddBody.parentCastId = a13Removal.target; }],
  ['parent URL', m => { m.data.castAddBody.parentUrl = 'https://example.com'; }],
  ['metadata', m => { m.data.castAddBody.mentions = [1]; }],
  ['chain', m => { m.data.castAddBody.chain = {}; }],
  ['format', m => { m.data.castAddBody.formatVersion = 1; }]
]) {
  test(`A13 original cast rejects substituted ${name}`, async () => {
    const api = createReactionStateApi(async url => {
      const message = a13Cast();

      if (url.includes('haatz')) mutate(message);

      return a13Json(message);
    });

    await assert.rejects(
      api.confirmOriginalCast(a13Original, a13Signal())
    );
  });
}

test('A13 removal confirms exact message and absence on both nodes', async () => {
  const calls = [];

  const api = createReactionStateApi(async url => {
    calls.push(url);
    return a13RemovalTransport(url);
  });

  assert.equal(
    await api.confirmCastRemoval(a13Removal, a13Signal()),
    true
  );

  assert.equal(calls.length, 4);
});

for (const [name, mutate] of [
  ['author', m => { m.data.fid = 1; }],
  ['signer', m => { m.signer = '0x' + 'ff'.repeat(32); }],
  ['timestamp', m => { m.data.timestamp++; }],
  ['network', m => { m.data.network = 'FARCASTER_NETWORK_TESTNET'; }],
  ['message type', m => { m.data.type = 'MESSAGE_TYPE_CAST_ADD'; }],
  ['target', m => {
    m.data.castRemoveBody.targetHash =
      Buffer.alloc(20, 255).toString('base64');
  }],
  ['invalid base64', m => { m.data.castRemoveBody.targetHash = 'invalid'; }],
  ['signature scheme', m => { m.signatureScheme = 'NONE'; }]
]) {
  test(`A13 removal rejects substituted ${name}`, async () => {
    const api = createReactionStateApi(async url => {
      if (url.includes('/v1/castsByFid?')) {
        const message = a13Remove();

        if (url.includes('haatz')) mutate(message);

        return a13Json({ messages: [message] });
      }

      return a13Absent();
    });

    await assert.rejects(
      api.confirmCastRemoval(a13Removal, a13Signal())
    );
  });
}

test('A13 absence alone cannot confirm deletion', async () => {
  const api = createReactionStateApi(async url =>
    url.includes('/v1/castsByFid?')
      ? a13Json({ messages: [] })
      : a13Absent()
  );

  await assert.rejects(
    api.confirmCastRemoval(a13Removal, a13Signal())
  );
});

test('A13 different removal hash cannot confirm deletion', async () => {
  const message = a13Remove();
  message.hash = '0x' + 'ff'.repeat(20);

  const api = createReactionStateApi(async url =>
    url.includes('/v1/castsByFid?')
      ? a13Json({ messages: [message] })
      : a13Absent()
  );

  await assert.rejects(
    api.confirmCastRemoval(a13Removal, a13Signal())
  );
});

test('A13 existing cast on either node prevents deletion confirmation', async () => {
  const api = createReactionStateApi(async url =>
    url.includes('/v1/castsByFid?')
      ? a13Json({ messages: [a13Remove()] })
      : url.includes('haatz')
        ? a13Absent()
        : a13Json(a13Cast())
  );

  await assert.rejects(
    api.confirmCastRemoval(a13Removal, a13Signal())
  );
});

test('A13 generic errors cannot establish cast absence', async () => {
  for (const status of [400, 404, 429, 500, 503]) {
    const api = createReactionStateApi(async url =>
      url.includes('/v1/castsByFid?')
        ? a13Json({ messages: [a13Remove()] })
        : a13Json({ error: 'Unavailable' }, status)
    );

    await assert.rejects(
      api.confirmCastRemoval(a13Removal, a13Signal())
    );
  }
});

test('A13 successful null response cannot establish absence', async () => {
  const api = createReactionStateApi(async url =>
    url.includes('/v1/castsByFid?')
      ? a13Json({ messages: [a13Remove()] })
      : a13Json(null)
  );

  await assert.rejects(
    api.confirmCastRemoval(a13Removal, a13Signal())
  );
});

test('A13 foreign removal target performs no requests', async () => {
  let calls = 0;

  const api = createReactionStateApi(async () => {
    calls++;
    throw new Error('Unexpected request');
  });

  await assert.rejects(
    api.confirmCastRemoval({
      ...a13Removal,
      target: { ...a13Removal.target, fid: '1' }
    }, a13Signal())
  );

  assert.equal(calls, 0);
});

test('A13 cancelled confirmation performs no requests', async () => {
  let calls = 0;
  const controller = new AbortController();
  controller.abort();

  const api = createReactionStateApi(async () => {
    calls++;
    throw new Error('Unexpected request');
  });

  await assert.rejects(
    api.confirmOriginalCast(a13Original, controller.signal)
  );

  await assert.rejects(
    api.confirmCastRemoval(a13Removal, controller.signal)
  );

  assert.equal(calls, 0);
});


const NATIVE_NODES = [
  'https://snap.farcaster.xyz:3381',
  'https://crackle.farcaster.xyz:3381'
];

function nativeFixture(handler) {
  const calls = [];

  const api = createFarcasterStateApi(
    async (url, init) => {
      const parsed = new URL(url);

      calls.push({ url: parsed, init });

      assert.ok(NATIVE_NODES.includes(parsed.origin));

      return handler(parsed, init);
    }
  );

  return { api, calls };
}

function nativeFollow() {
  return {
    hash: HASH,
    signer: SIGNER,
    signature: 'A'.repeat(86) + '==',
    hashScheme: 'HASH_SCHEME_BLAKE3',
    signatureScheme: 'SIGNATURE_SCHEME_ED25519',
    data: {
      fid: Number(ACTOR),
      type: 'MESSAGE_TYPE_LINK_ADD',
      network: NETWORK,
      timestamp: 155429715,
      linkBody: {
        type: 'follow',
        displayTimestamp: null,
        targetFid: Number(TARGET.fid)
      }
    }
  };
}

function nativeAbsent(kind) {
  return {
    ...missing,
    error: `Failed to get ${kind}`
  };
}

test('Farcaster reaction reads use only the native node pair',
  async () => {
    const f = nativeFixture(url =>
      json(
        url.pathname === '/v1/castById'
          ? cast()
          : reaction()
      )
    );

    assert.deepEqual(
      await f.api.getLike(ACTOR, TARGET, signal()),
      {
        liked: true,
        hash: HASH,
        signer: SIGNER,
        timestamp: 155429715
      }
    );

    assert.equal(f.calls.length, 4);

    for (const path of [
      '/v1/castById',
      '/v1/reactionById'
    ]) {
      assert.deepEqual(
        f.calls.filter(c => c.url.pathname === path)
          .map(c => c.url.origin).sort(),
        [...NATIVE_NODES].sort()
      );
    }

    for (const { init } of f.calls) {
      assert.equal(init.method, 'GET');
      assert.equal(init.credentials, 'omit');
      assert.equal(init.redirect, 'error');
      assert.equal(init.cache, 'no-store');
      assert.equal(init.referrerPolicy, 'no-referrer');
    }
  }
);

test('Farcaster reaction absence requires exact error contract',
  async () => {
    const f = nativeFixture(url =>
      url.pathname === '/v1/castById'
        ? json(cast())
        : json(nativeAbsent('reaction'), 400)
    );

    assert.deepEqual(
      await f.api.getLike(ACTOR, TARGET, signal()),
      { liked: false }
    );

    for (const malformed of [
      { ...missing, extra: true },
      {
        ...missing,
        error_detail: missing.error_detail + ' unexpected'
      },
      {
        ...missing,
        error: 'Failed to get cast'
      },
      {
        error: 'Bad request'
      }
    ]) {
      const bad = nativeFixture(url =>
        url.pathname === '/v1/castById'
          ? json(cast())
          : json(malformed, 400)
      );

      await assert.rejects(
        bad.api.getLike(ACTOR, TARGET, signal()),
        /Unrecognized reaction absence/
      );
    }
  }
);

test('Farcaster generic HTTP failures never establish absence',
  async () => {
    for (const status of [201, 401, 403, 404, 429, 500]) {
      const f = nativeFixture(url =>
        url.pathname === '/v1/castById'
          ? json(cast())
          : json(missing, status)
      );

      await assert.rejects(
        f.api.getLike(ACTOR, TARGET, signal()),
        /lookup unavailable/
      );
    }
  }
);

test('Farcaster follow confirmation accepts native numeric FIDs',
  async () => {
    const f = nativeFixture(url => {
      assert.equal(url.pathname, '/v1/linkById');
      assert.equal(url.searchParams.get('fid'), ACTOR);
      assert.equal(
        url.searchParams.get('target_fid'), TARGET.fid
      );
      assert.equal(
        url.searchParams.get('link_type'), 'follow'
      );

      return json(nativeFollow());
    });

    assert.deepEqual(
      await f.api.getFollow(ACTOR, TARGET.fid, signal()),
      {
        following: true,
        hash: HASH,
        signer: SIGNER,
        timestamp: 155429715,
        displayTimestamp: null,
        signature: 'A'.repeat(86) + '=='
      }
    );

    assert.equal(f.calls.length, 2);
  }
);

test('Farcaster follow absence requires agreement',
  async () => {
    const absent = nativeFixture(() =>
      json(nativeAbsent('link'), 400)
    );

    assert.deepEqual(
      await absent.api.getFollow(
        ACTOR, TARGET.fid, signal()
      ),
      { following: false }
    );

    const conflict = nativeFixture(url =>
      url.origin === NATIVE_NODES[0]
        ? json(nativeFollow())
        : json(nativeAbsent('link'), 400)
    );

    await assert.rejects(
      conflict.api.getFollow(
        ACTOR, TARGET.fid, signal()
      ),
      /Conflicting relationship state/
    );
  }
);

test('Farcaster original casts and replies require exact confirmation',
  async () => {
    const expected = {
      fid: ACTOR,
      hash: HASH,
      signer: SIGNER,
      timestamp: 155429715,
      text: 'Synthetic offline cast'
    };

    const payload = {
      hash: HASH,
      signer: SIGNER,
      hashScheme: 'HASH_SCHEME_BLAKE3',
      signatureScheme: 'SIGNATURE_SCHEME_ED25519',
      data: {
        type: 'MESSAGE_TYPE_CAST_ADD',
        network: NETWORK,
        fid: Number(ACTOR),
        timestamp: expected.timestamp,
        castAddBody: {
          text: expected.text
        }
      }
    };

    const original = nativeFixture(() => json(payload));

    assert.equal(
      await original.api.confirmOriginalCast(
        expected, signal()
      ),
      true
    );

    const reply = nativeFixture(() =>
      json({
        ...payload,
        data: {
          ...payload.data,
          castAddBody: {
            text: expected.text,
            parentCastId: {
              fid: Number(TARGET.fid),
              hash: TARGET.hash
            }
          }
        }
      })
    );

    assert.equal(
      await reply.api.confirmReply(
        { ...expected, parent: TARGET },
        signal()
      ),
      true
    );

    assert.equal(original.calls.length, 2);
    assert.equal(reply.calls.length, 2);

    await assert.rejects(
      original.api.confirmOriginalCast(
        { ...expected, text: 'Wrong text' },
        signal()
      ),
      /confirmation mismatch/
    );
  }
);

test('Farcaster deletion requires exact removal and target absence',
  async () => {
    const expected = {
      fid: TARGET.fid,
      hash: HASH,
      signer: SIGNER,
      timestamp: 155429715,
      target: TARGET
    };

    const removal = {
      hash: HASH,
      signer: SIGNER,
      hashScheme: 'HASH_SCHEME_BLAKE3',
      signatureScheme: 'SIGNATURE_SCHEME_ED25519',
      data: {
        type: 'MESSAGE_TYPE_CAST_REMOVE',
        network: NETWORK,
        fid: Number(TARGET.fid),
        timestamp: expected.timestamp,
        castRemoveBody: {
          targetHash: Buffer.from(
            TARGET.hash.slice(2), 'hex'
          ).toString('base64')
        }
      }
    };

    const f = nativeFixture(url =>
      url.pathname === '/v1/castsByFid'
        ? json({ messages: [removal] })
        : json(nativeAbsent('cast'), 400)
    );

    assert.equal(
      await f.api.confirmCastRemoval(expected, signal()),
      true
    );

    assert.equal(f.calls.length, 4);

    const missingRemoval = nativeFixture(url =>
      url.pathname === '/v1/castsByFid'
        ? json({ messages: [] })
        : json(nativeAbsent('cast'), 400)
    );

    await assert.rejects(
      missingRemoval.api.confirmCastRemoval(
        expected, signal()
      ),
      /Exact removal message not found/
    );

    const stillPresent = nativeFixture(url =>
      url.pathname === '/v1/castsByFid'
        ? json({ messages: [removal] })
        : json(cast())
    );

    await assert.rejects(
      stillPresent.api.confirmCastRemoval(
        expected, signal()
      ),
      /Removed cast remains available/
    );
  }
);

test('Farcaster cancellation performs no network reads',
  async () => {
    const controller = new AbortController();
    controller.abort();

    const f = nativeFixture(() => {
      throw new Error('Unexpected network read');
    });

    await assert.rejects(
      f.api.getLike(ACTOR, TARGET, controller.signal)
    );

    await assert.rejects(
      f.api.getFollow(
        ACTOR, TARGET.fid, controller.signal
      )
    );

    assert.equal(f.calls.length, 0);
  }
);
