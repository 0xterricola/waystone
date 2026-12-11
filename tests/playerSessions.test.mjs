import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/auth/playerSessions.ts', import.meta.url),
  'utf8'
);

const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext
  }
});

const {
  emptyPlayerSessions,
  connectPlayerSession,
  disconnectPlayerSession,
  expirePlayerSessions,
  setPrimaryIdentity,
  secondaryIdentity
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const NOW = 1000000;

const fc = {
  identity: { network: 'farcaster', fid: '42' },
  expiresAt: NOW + 1000
};

const hs = {
  identity: { network: 'hypersnap', fid: '42' },
  expiresAt: NOW + 2000
};

const connect = (state, session) =>
  connectPlayerSession(state, session, NOW);

const both = () =>
  connect(connect(emptyPlayerSessions(), fc), hs);

test('guest begins without connected identities', () => {
  assert.deepEqual(emptyPlayerSessions(), {
    accounts: {},
    primary: null
  });
});

test('first Farcaster connection becomes primary', () => {
  const state = connect(emptyPlayerSessions(), fc);
  assert.equal(state.primary, 'farcaster');
  assert.equal(state.accounts.farcaster, fc);
});

test('first Hypersnap connection becomes primary', () => {
  const state = connect(emptyPlayerSessions(), hs);
  assert.equal(state.primary, 'hypersnap');
});

test('second connection preserves primary preference', () => {
  const state = both();
  assert.equal(state.primary, 'farcaster');
  assert.equal(secondaryIdentity(state, NOW), 'hypersnap');
});

test('reverse connection order preserves preference', () => {
  const state = connect(connect(emptyPlayerSessions(), hs), fc);
  assert.equal(state.primary, 'hypersnap');
  assert.equal(secondaryIdentity(state, NOW), 'farcaster');
});

test('identical FIDs remain independent identities', () => {
  const state = both();
  assert.equal(state.accounts.farcaster, fc);
  assert.equal(state.accounts.hypersnap, hs);
  assert.notEqual(
    state.accounts.farcaster,
    state.accounts.hypersnap
  );
});

test('primary preference can be changed explicitly', () => {
  const state = setPrimaryIdentity(both(), 'hypersnap', NOW);
  assert.equal(state.primary, 'hypersnap');
  assert.equal(secondaryIdentity(state, NOW), 'farcaster');
});

test('disconnected identity cannot become primary', () => {
  assert.throws(() =>
    setPrimaryIdentity(
      connect(emptyPlayerSessions(), fc),
      'hypersnap',
      NOW
    )
  );
});

test('secondary disconnect preserves primary', () => {
  const state = disconnectPlayerSession(
    both(), 'hypersnap', NOW
  );
  assert.equal(state.primary, 'farcaster');
  assert.equal(state.accounts.farcaster, fc);
  assert.equal(state.accounts.hypersnap, undefined);
});

test('primary disconnect promotes remaining account', () => {
  const state = disconnectPlayerSession(
    both(), 'farcaster', NOW
  );
  assert.equal(state.primary, 'hypersnap');
  assert.equal(state.accounts.hypersnap, hs);
});

test('last disconnect restores guest mode', () => {
  const state = disconnectPlayerSession(
    connect(emptyPlayerSessions(), fc),
    'farcaster',
    NOW
  );
  assert.deepEqual(state, emptyPlayerSessions());
});

test('primary expiration preserves secondary session', () => {
  const state = expirePlayerSessions(both(), fc.expiresAt);
  assert.equal(state.primary, 'hypersnap');
  assert.equal(state.accounts.farcaster, undefined);
  assert.equal(state.accounts.hypersnap, hs);
});

test('secondary expiration preserves primary session', () => {
  const state = setPrimaryIdentity(both(), 'hypersnap', NOW);
  const expired = expirePlayerSessions(state, fc.expiresAt);
  assert.equal(expired.primary, 'hypersnap');
  assert.equal(expired.accounts.hypersnap, hs);
  assert.equal(expired.accounts.farcaster, undefined);
});

test('expiration of both accounts restores guest mode', () => {
  assert.deepEqual(
    expirePlayerSessions(both(), hs.expiresAt),
    emptyPlayerSessions()
  );
});

test('expired and non-finite sessions are rejected', () => {
  for (const expiresAt of [NOW, NOW - 1, NaN, Infinity]) {
    assert.throws(() =>
      connect(emptyPlayerSessions(), { ...fc, expiresAt })
    );
  }
});

test('unsupported networks are rejected', () => {
  assert.throws(() =>
    connect(emptyPlayerSessions(), {
      ...fc,
      identity: { network: 'unknown', fid: '42' }
    })
  );
});

test('reconnection replaces only its network session', () => {
  const original = both();
  const replacement = {
    ...fc,
    identity: { network: 'farcaster', fid: '99' }
  };
  const state = connect(original, replacement);

  assert.equal(state.accounts.farcaster, replacement);
  assert.equal(state.accounts.hypersnap, hs);
  assert.equal(state.primary, 'farcaster');
  assert.equal(original.accounts.farcaster, fc);
});

test('session operations preserve previous state', () => {
  const original = both();
  Object.freeze(original.accounts);
  Object.freeze(original);

  const updated = disconnectPlayerSession(
    original, 'farcaster', NOW
  );

  assert.equal(original.accounts.farcaster, fc);
  assert.equal(updated.accounts.farcaster, undefined);
});

test('unchanged expiration preserves state identity', () => {
  const state = both();
  assert.equal(expirePlayerSessions(state, NOW), state);
});

test('expired identities cannot be selected as primary', () => {
  assert.throws(() =>
    setPrimaryIdentity(both(), 'farcaster', fc.expiresAt)
  );
});

test('expired identities are excluded from secondary selection', () => {
  assert.equal(
    secondaryIdentity(both(), fc.expiresAt),
    null
  );
});
