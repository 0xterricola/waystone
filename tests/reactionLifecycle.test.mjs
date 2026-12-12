import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/auth/reactionLifecycle.ts', import.meta.url),
  'utf8'
);

const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext
  }
});

const {
  initialReactionLifecycle,
  advanceReactionLifecycle,
  canPublishReaction
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const NOW = 1796898713000;

const step = (state, type, extra = {}) =>
  advanceReactionLifecycle(state, {
    type,
    generation: state.generation,
    ...extra
  });

const begin = () =>
  step(initialReactionLifecycle(), 'begin');

const registering = () =>
  step(begin(), 'dispatch');

const active = () =>
  step(registering(), 'confirm', {
    now: NOW,
    expiresAt: NOW + 3600_000
  });

test('initial state cannot publish', () => {
  const state = initialReactionLifecycle();

  assert.equal(state.phase, 'disabled');
  assert.equal(canPublishReaction(state, NOW), false);
  assert.equal(Object.isFrozen(state), true);
});

test('authorization advances generation', () => {
  const state = begin();

  assert.equal(state.phase, 'authorizing');
  assert.equal(state.generation, 1);
  assert.equal(canPublishReaction(state, NOW), false);
});

test('registration dispatch does not activate publishing', () => {
  const state = registering();

  assert.equal(state.phase, 'registering');
  assert.equal(canPublishReaction(state, NOW), false);
});

test('confirmed registration activates publishing', () => {
  const state = active();

  assert.equal(state.phase, 'active');
  assert.equal(canPublishReaction(state, NOW), true);
});

test('confirmation before dispatch is rejected', () => {
  assert.throws(() =>
    step(begin(), 'confirm', {
      now: NOW,
      expiresAt: NOW + 1000
    }),
    /Invalid registration confirmation/
  );
});

test('authorization lifetime cannot exceed one hour', () => {
  for (const expiresAt of [
    NOW,
    NOW - 1,
    NOW + 3600_001,
    Infinity,
    NaN
  ]) {
    assert.throws(() =>
      step(registering(), 'confirm', {
        now: NOW,
        expiresAt
      }),
      /lifetime/
    );
  }
});

test('pre-dispatch failure closes authorization', () => {
  const state = step(begin(), 'fail');

  assert.equal(state.phase, 'closed');
  assert.equal(step(state, 'begin').generation, 2);
});

test('post-dispatch failure retains uncertain state', () => {
  const state = step(registering(), 'fail');

  assert.equal(state.phase, 'uncertain');
  assert.equal(canPublishReaction(state, NOW), false);
  assert.throws(() => step(state, 'begin'));
});

test('concurrent authorization attempts are blocked', () => {
  for (const state of [
    begin(),
    registering(),
    active(),
    step(registering(), 'fail'),
    step(active(), 'revoke')
  ]) {
    assert.throws(
      () => step(state, 'begin'),
      /already pending or active/
    );
  }
});

test('revocation immediately disables publishing', () => {
  const state = step(active(), 'revoke');

  assert.equal(state.phase, 'revoking');
  assert.equal(canPublishReaction(state, NOW), false);
});

test('confirmed removal permits a new authorization', () => {
  const state = step(
    step(active(), 'revoke'),
    'removed'
  );

  assert.equal(state.phase, 'closed');
  assert.equal(step(state, 'begin').generation, 2);
});

test('failed revocation remains uncertain', () => {
  const state = step(
    step(active(), 'revoke'),
    'fail'
  );

  assert.equal(state.phase, 'uncertain');
  assert.equal(canPublishReaction(state, NOW), false);
  assert.equal(step(state, 'revoke').phase, 'revoking');
});

test('expiration disables publishing at exact deadline', () => {
  const state = active();

  assert.equal(
    canPublishReaction(state, NOW + 3599999), true
  );

  assert.equal(
    canPublishReaction(state, NOW + 3600000), false
  );

  assert.equal(
    step(state, 'expire', {
      now: NOW + 3600000
    }).phase,
    'uncertain'
  );
});

test('late completion from old generation is ignored', () => {
  const state = step(
    step(begin(), 'fail'),
    'begin'
  );

  assert.equal(
    step(state, 'confirm', {
      generation: 1,
      now: NOW,
      expiresAt: NOW + 1000
    }),
    state
  );
});

test('abandoning uncertain state cannot permit replacement', () => {
  const state = step(registering(), 'fail');

  assert.equal(step(state, 'abandon'), state);
  assert.throws(() => step(state, 'begin'));
});

test('removal cannot be confirmed outside revocation', () => {
  assert.throws(
    () => step(active(), 'removed'),
    /Invalid removal confirmation/
  );
});

test('invalid clocks fail closed', () => {
  for (const now of [NaN, Infinity, -1, 1.5]) {
    assert.equal(
      canPublishReaction(active(), now), false
    );
  }
});
