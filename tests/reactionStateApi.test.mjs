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

const { createReactionStateApi } = await import(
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
