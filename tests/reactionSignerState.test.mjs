import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/auth/reactionSignerState.ts', import.meta.url),
  'utf8'
);

const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext
  }
});

const {
  signerNoncePath,
  parseSignerNonces,
  requireNonceAgreement,
  nextSignerNonce,
  parseConfirmedSigner
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const NOW = 1796898713;

const expected = {
  fid: '21024',
  publicKey: '0x' + 'ab'.repeat(32),
  nonce: 7
};

const signer = {
  fid: 21024,
  requestFid: 21024,
  key: expected.publicKey,
  source: 'SIGNER_SOURCE_OFFCHAIN',
  keyType: 1,
  nonce: 7,
  scopes: [
    'MESSAGE_TYPE_CAST_ADD',
    'MESSAGE_TYPE_CAST_REMOVE',
    'MESSAGE_TYPE_REACTION_ADD',
    'MESSAGE_TYPE_REACTION_REMOVE',
    'MESSAGE_TYPE_LINK_ADD',
    'MESSAGE_TYPE_LINK_REMOVE'
  ],
  ttl: 3600,
  addedAt: NOW - 120,
  lastUsedAt: NOW - 60,
  expiresAt: NOW + 3540
};

const parse = changes =>
  parseConfirmedSigner(
    { signer: { ...signer, ...changes } },
    expected,
    NOW
  );

test('nonce path preserves literal query brackets', () => {
  assert.equal(
    signerNoncePath('21024'),
    '/v1/signersByFid?fid=21024&pageSize=1' +
      '&requester_fids[0]=21024'
  );
});

test('nonce path rejects query injection', () => {
  assert.throws(
    () => signerNoncePath('42&other=true'),
    /FID/
  );
});

test('explicit zero requester nonce is valid', () => {
  assert.deepEqual(
    parseSignerNonces({
      currentUserNonce: 1795991817,
      requesterFidNonces: { '21024': 0 }
    }, '21024'),
    { user: 1795991817, requester: 0 }
  );
});

test('missing requester nonce fails closed', () => {
  for (const payload of [
    { currentUserNonce: 7 },
    { currentUserNonce: 7, requesterFidNonces: {} },
    { currentUserNonce: 7, requesterFidNonces: null }
  ]) {
    assert.throws(() =>
      parseSignerNonces(payload, '21024')
    );
  }
});

test('invalid nonces are rejected', () => {
  for (const value of [
    -1, NaN, 1.5, '7', 4294967296
  ]) {
    assert.throws(() =>
      parseSignerNonces({
        currentUserNonce: value,
        requesterFidNonces: { '21024': 0 }
      }, '21024')
    );
  }
});

test('matching node nonces are accepted', () => {
  assert.deepEqual(
    requireNonceAgreement(
      { user: 7, requester: 0 },
      { user: 7, requester: 0 }
    ),
    { user: 7, requester: 0 }
  );
});

test('disagreement in either namespace is rejected', () => {
  for (const other of [
    { user: 8, requester: 0 },
    { user: 7, requester: 1 }
  ]) {
    assert.throws(() =>
      requireNonceAgreement(
        { user: 7, requester: 0 }, other
      ), /Conflicting/
    );
  }
});

test('nonce advancement rejects overflow', () => {
  assert.equal(nextSignerNonce(0), 1);
  assert.equal(nextSignerNonce(7), 8);

  assert.throws(
    () => nextSignerNonce(4294967295),
    /exhausted/
  );
});

test('exact restricted signer is accepted', () => {
  assert.deepEqual(parse({}), {
    ...expected,
    addedAt: signer.addedAt,
    lastUsedAt: signer.lastUsedAt,
    expiresAt: signer.expiresAt
  });
});

test('signer identity substitution is rejected', () => {
  for (const changes of [
    { fid: 21025 },
    { requestFid: 21025 },
    { key: '0x' + 'cd'.repeat(32) },
    { nonce: 8 },
    { keyType: 2 },
    { source: 'SIGNER_SOURCE_ONCHAIN' }
  ]) {
    assert.throws(() => parse(changes), /identity mismatch/);
  }
});

test('broader or incomplete scopes are rejected', () => {
  const exact = [...signer.scopes];

  for (const scopes of [
    [],
    ['MESSAGE_TYPE_REACTION_ADD'],
    [
      'MESSAGE_TYPE_REACTION_ADD',
      'MESSAGE_TYPE_REACTION_REMOVE'
    ],
    [
      'MESSAGE_TYPE_CAST_ADD',
      'MESSAGE_TYPE_REACTION_ADD',
      'MESSAGE_TYPE_REACTION_REMOVE'
    ],
    [...exact, 'MESSAGE_TYPE_LINK_ADD'],
    [...exact, 'MESSAGE_TYPE_LINK_REMOVE'],
    [...exact, 'MESSAGE_TYPE_USER_DATA_ADD'],
    [...exact, 'MESSAGE_TYPE_CAST_REMOVE'],
    [
      'MESSAGE_TYPE_CAST_ADD',
      'MESSAGE_TYPE_CAST_REMOVE',
      'MESSAGE_TYPE_REACTION_ADD',
      'MESSAGE_TYPE_REACTION_ADD'
    ],
    [
      'MESSAGE_TYPE_CAST_ADD',
      'MESSAGE_TYPE_LINK_ADD',
      'MESSAGE_TYPE_REACTION_ADD',
      'MESSAGE_TYPE_REACTION_REMOVE'
    ],
    ...exact.map(omitted =>
      exact.filter(scope => scope !== omitted)
    )
  ]) {
    assert.throws(() => parse({ scopes }), /scopes/);
  }
});

test('unexpected TTL is rejected', () => {
  assert.throws(
    () => parse({ ttl: 7776000 }),
    /TTL/
  );
});

test('expired signer is rejected', () => {
  assert.throws(() => parse({
    addedAt: NOW - 7200,
    lastUsedAt: NOW - 3600,
    expiresAt: NOW
  }), /lifetime/);
});

test('inconsistent timestamps are rejected', () => {
  for (const changes of [
    { expiresAt: NOW + 999999 },
    { addedAt: NOW },
    { lastUsedAt: NOW + 61 },
    { addedAt: '1796898000' }
  ]) {
    assert.throws(() => parse(changes));
  }
});

test('native and uint64 FIDs preserve precision', () => {
  for (const fid of [
    '4294967296',
    '18446744073709551615'
  ]) {
    const result = parseConfirmedSigner({
      signer: { ...signer, fid, requestFid: fid }
    }, { ...expected, fid }, NOW);

    assert.equal(result.fid, fid);
  }
});

test('unsafe numeric FIDs are rejected', () => {
  assert.throws(
    () => parse({ fid: Number.MAX_SAFE_INTEGER + 1 }),
    /Unsafe numeric FID/
  );
});


test('exact publishing scopes are accepted in any order', () => {
  assert.doesNotThrow(() => parse({
    scopes: [
      'MESSAGE_TYPE_REACTION_REMOVE',
      'MESSAGE_TYPE_CAST_REMOVE',
      'MESSAGE_TYPE_CAST_ADD',
      'MESSAGE_TYPE_REACTION_ADD',
      'MESSAGE_TYPE_LINK_REMOVE',
      'MESSAGE_TYPE_LINK_ADD'
    ]
  }));
});


test('legacy A13 scopes and same-cardinality substitutions are rejected', () => {
  const exact = [...signer.scopes];

  for (const scopes of [
    exact.slice(0, 4),
    [...exact.slice(0, 5), exact[0]],
    [...exact.slice(0, 5), 'MESSAGE_TYPE_LINK_COMPACT_STATE'],
    [...exact.slice(0, 5), 'MESSAGE_TYPE_KEY_ADD'],
    [...exact.slice(0, 5), 'MESSAGE_TYPE_USER_DATA_ADD']
  ]) {
    assert.throws(
      () => parse({ scopes }),
      /scopes/
    );
  }
});
