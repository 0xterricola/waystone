import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function moduleUrl(path, imports = {}) {
  const source = readFileSync(
    new URL(path, import.meta.url), 'utf8'
  );

  let { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext
    }
  });

  for (const [name, url] of Object.entries(imports)) {
    outputText = outputText.replaceAll(
      "'" + name + "'",
      JSON.stringify(url)
    ).replaceAll(
      '"' + name + '"',
      JSON.stringify(url)
    );
  }

  return 'data:text/javascript;base64,' +
    Buffer.from(outputText).toString('base64');
}

const identity = moduleUrl(
  '../src/auth/identity.ts'
);

const registry = moduleUrl(
  '../src/auth/hypersnapRegistry.ts',
  { './identity': identity }
);

const state = moduleUrl(
  '../src/auth/reactionSignerState.ts'
);

const { createReactionSignerApi } = await import(
  moduleUrl('../src/auth/reactionSignerApi.ts', {
    './reactionSignerState': state,
    './hypersnapRegistry': registry
  })
);

const expected = {
  fid: '21024',
  publicKey: '0x' + 'ab'.repeat(32),
  nonce: 8
};

const now = Math.floor(Date.now() / 1000);

const signer = {
  fid: 21024,
  requestFid: 21024,
  key: expected.publicKey,
  nonce: 8,
  keyType: 1,
  source: 'SIGNER_SOURCE_OFFCHAIN',
  scopes: [
    'MESSAGE_TYPE_CAST_ADD',
    'MESSAGE_TYPE_CAST_REMOVE',
    'MESSAGE_TYPE_REACTION_ADD',
    'MESSAGE_TYPE_REACTION_REMOVE',
    'MESSAGE_TYPE_LINK_ADD',
    'MESSAGE_TYPE_LINK_REMOVE'
  ],
  ttl: 3600,
  addedAt: now - 120,
  lastUsedAt: now - 60,
  expiresAt: now + 3540
};

const nonces = {
  currentUserNonce: 7,
  requesterFidNonces: { '21024': 0 }
};

const signal = () => new AbortController().signal;

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

test('nonce lookup uses both fixed nodes', async () => {
  const calls = [];

  const api = createReactionSignerApi(async (url, init) => {
    calls.push({ url, init });
    return json(nonces);
  });

  assert.deepEqual(
    await api.getNonces('21024', signal()),
    { user: 7, requester: 0 }
  );

  assert.equal(calls.length, 2);

  assert.deepEqual(
    calls.map(call => new URL(call.url).hostname).sort(),
    ['haatz.quilibrium.com', 'hypersnap.imgnai.com']
  );

  for (const { url, init } of calls) {
    assert.match(url, /requester_fids\[0\]=21024$/);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.referrerPolicy, 'no-referrer');
    assert.ok(init.signal instanceof AbortSignal);
  }
});

test('conflicting node nonces fail closed', async () => {
  const api = createReactionSignerApi(async url =>
    json({
      ...nonces,
      currentUserNonce: url.includes('haatz') ? 7 : 8
    })
  );

  await assert.rejects(
    api.getNonces('21024', signal()),
    /Conflicting/
  );
});

test('missing requester nonce fails closed', async () => {
  const api = createReactionSignerApi(async () =>
    json({ currentUserNonce: 7 })
  );

  await assert.rejects(
    api.getNonces('21024', signal())
  );
});

test('unavailable node prevents confirmation', async () => {
  const api = createReactionSignerApi(async url =>
    url.includes('haatz')
      ? json({ signer })
      : json({}, 503)
  );

  await assert.rejects(
    api.confirmSigner(expected, signal()),
    /HTTP 503/
  );
});

test('oversized responses are rejected', async () => {
  const api = createReactionSignerApi(async () =>
    new Response('x'.repeat(65537))
  );

  await assert.rejects(
    api.getNonces('21024', signal()),
    /too large/
  );
});

test('pre-aborted operations perform no requests', async () => {
  let calls = 0;
  const controller = new AbortController();

  controller.abort();

  const api = createReactionSignerApi(async () => {
    calls++;
    return json(nonces);
  });

  await assert.rejects(
    api.getNonces('21024', controller.signal)
  );

  assert.equal(calls, 0);
});

test('abort during transport prevents acceptance', async () => {
  const controller = new AbortController();

  const api = createReactionSignerApi(async () => {
    controller.abort();
    return json(nonces);
  });

  await assert.rejects(
    api.getNonces('21024', controller.signal)
  );
});

test('matching restricted signer is confirmed', async () => {
  const api = createReactionSignerApi(async () =>
    json({ signer })
  );

  const result = await api.confirmSigner(expected, signal());

  assert.equal(result.fid, expected.fid);
  assert.equal(result.publicKey, expected.publicKey);
  assert.equal(result.expiresAt, signer.expiresAt);
});

test('broader scopes from either node are rejected', async () => {
  const api = createReactionSignerApi(async url =>
    json({
      signer: {
        ...signer,
        scopes: url.includes('haatz')
          ? signer.scopes
          : [...signer.scopes, 'MESSAGE_TYPE_LINK_COMPACT_STATE']
      }
    })
  );

  await assert.rejects(
    api.confirmSigner(expected, signal()),
    /scopes/
  );
});

test('conflicting registration timestamps are rejected', async () => {
  const api = createReactionSignerApi(async url =>
    json({
      signer: {
        ...signer,
        addedAt: signer.addedAt +
          (url.includes('haatz') ? 0 : 1)
      }
    })
  );

  await assert.rejects(
    api.confirmSigner(expected, signal()),
    /Conflicting signer registration/
  );
});

test('replication lag retains earliest expiration', async () => {
  const api = createReactionSignerApi(async url => {
    const delta = url.includes('haatz') ? 0 : 30;

    return json({
      signer: {
        ...signer,
        lastUsedAt: signer.lastUsedAt + delta,
        expiresAt: signer.expiresAt + delta
      }
    });
  });

  const result = await api.confirmSigner(expected, signal());

  assert.equal(result.lastUsedAt, signer.lastUsedAt);
  assert.equal(result.expiresAt, signer.expiresAt);
});

test('invalid lookup input performs no requests', async () => {
  let calls = 0;

  const api = createReactionSignerApi(async () => {
    calls++;
    return json({ signer });
  });

  for (const changes of [
    { fid: '42&fid=7' },
    { publicKey: '0x1234' },
    { nonce: 0 },
    { nonce: 4294967296 }
  ]) {
    await assert.rejects(
      api.confirmSigner(
        { ...expected, ...changes }, signal()
      )
    );
  }

  assert.equal(calls, 0);
});

const explicitAbsent = {
  error: 'Failed to get signer',
  error_detail:
    'status: NotFound, message: "Active signer not found", ' +
    'details: [], metadata: MetadataMap { headers: {} }'
};

test('explicit absence on both nodes is confirmed', async () => {
  let calls = 0;

  const api = createReactionSignerApi(async () => {
    calls++;
    return json(explicitAbsent, 400);
  });

  assert.equal(
    await api.confirmSignerAbsent(
      expected.fid, expected.publicKey, signal()
    ),
    true
  );

  assert.equal(calls, 2);
});

test('existing signer on either node prevents absence confirmation', async () => {
  for (const activeNode of ['haatz', 'imgnai']) {
    const api = createReactionSignerApi(async url =>
      url.includes(activeNode)
        ? json({ signer })
        : json(explicitAbsent, 400)
    );

    assert.equal(
      await api.confirmSignerAbsent(
        expected.fid, expected.publicKey, signal()
      ),
      false
    );
  }
});

test('generic HTTP 400 cannot establish absence', async () => {
  const api = createReactionSignerApi(async () =>
    json({ error: 'Invalid query' }, 400)
  );

  await assert.rejects(
    api.confirmSignerAbsent(
      expected.fid, expected.publicKey, signal()
    ),
    /Unrecognized/
  );
});

test('unavailable nodes cannot establish absence', async () => {
  for (const status of [404, 429, 500, 503]) {
    const api = createReactionSignerApi(async () =>
      json(explicitAbsent, status)
    );

    await assert.rejects(
      api.confirmSignerAbsent(
        expected.fid, expected.publicKey, signal()
      )
    );
  }
});

test('successful null response cannot establish absence', async () => {
  const api = createReactionSignerApi(async () =>
    json(null)
  );

  await assert.rejects(
    api.confirmSignerAbsent(
      expected.fid, expected.publicKey, signal()
    ),
    /Invalid signer lookup/
  );
});

test('invalid absence lookup performs no requests', async () => {
  let calls = 0;

  const api = createReactionSignerApi(async () => {
    calls++;
    return json(explicitAbsent, 400);
  });

  await assert.rejects(
    api.confirmSignerAbsent(
      '21024&fid=42', expected.publicKey, signal()
    )
  );

  await assert.rejects(
    api.confirmSignerAbsent(
      expected.fid, '0x1234', signal()
    )
  );

  assert.equal(calls, 0);
});

test('cancelled absence verification cannot succeed', async () => {
  const controller = new AbortController();

  const api = createReactionSignerApi(async () => {
    controller.abort();
    return json(explicitAbsent, 400);
  });

  await assert.rejects(
    api.confirmSignerAbsent(
      expected.fid,
      expected.publicKey,
      controller.signal
    )
  );
});


test('incomplete publishing scopes cannot activate A14 signer', async () => {
  const api = createReactionSignerApi(async url =>
    json({
      signer: {
        ...signer,
        scopes: url.includes('haatz')
          ? signer.scopes
          : signer.scopes.filter(
              scope => scope !== 'MESSAGE_TYPE_CAST_REMOVE'
            )
      }
    })
  );

  await assert.rejects(
    api.confirmSigner(expected, signal()),
    /scopes/
  );
});


test('legacy A13 signer on either node cannot activate A14 publishing', async () => {
  for (const legacyNode of ['haatz', 'imgnai']) {
    const api = createReactionSignerApi(async url =>
      json({
        signer: {
          ...signer,
          scopes: url.includes(legacyNode)
            ? signer.scopes.slice(0, 4)
            : signer.scopes
        }
      })
    );

    await assert.rejects(
      api.confirmSigner(expected, signal()),
      /scopes/
    );
  }
});
