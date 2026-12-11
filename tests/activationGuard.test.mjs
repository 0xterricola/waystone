import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/auth/activationGuard.ts', import.meta.url),
  'utf8'
);

const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext
  }
});

const { ActivationGuard } = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const NOW = 1000000;

function session(network = 'farcaster', expiresAt = NOW + 1000) {
  return {
    identity: { network, fid: '42' },
    expiresAt
  };
}

test('accept active valid authentication attempt', () => {
  const guard = new ActivationGuard();
  const attempt = guard.begin('farcaster');

  assert.equal(
    guard.consume(attempt, session(), NOW), true
  );
});

test('reject completion after cancellation', () => {
  const guard = new ActivationGuard();
  const attempt = guard.begin('farcaster');

  guard.cancel();

  assert.equal(
    guard.consume(attempt, session(), NOW), false
  );
});

test('reject duplicate completion', () => {
  const guard = new ActivationGuard();
  const attempt = guard.begin('farcaster');

  assert.equal(
    guard.consume(attempt, session(), NOW), true
  );

  assert.equal(
    guard.consume(attempt, session(), NOW), false
  );
});

test('reject stale completion after same-network retry', () => {
  const guard = new ActivationGuard();
  const old = guard.begin('farcaster');

  guard.cancel();

  const current = guard.begin('farcaster');

  assert.notEqual(old, current);

  assert.equal(
    guard.consume(old, session(), NOW), false
  );

  assert.equal(
    guard.consume(current, session(), NOW), true
  );
});

test('reject previous attempt after network switch', () => {
  const guard = new ActivationGuard();
  const old = guard.begin('farcaster');
  const current = guard.begin('hypersnap');

  assert.equal(
    guard.consume(old, session(), NOW), false
  );

  assert.equal(
    guard.consume(current, session('hypersnap'), NOW),
    true
  );
});

test('reject wrong session network', () => {
  const guard = new ActivationGuard();
  const attempt = guard.begin('farcaster');

  assert.equal(
    guard.consume(attempt, session('hypersnap'), NOW),
    false
  );

  assert.equal(
    guard.consume(attempt, session(), NOW), true
  );
});

test('reject expired and non-finite expiration', () => {
  const guard = new ActivationGuard();
  const attempt = guard.begin('farcaster');

  for (const expiresAt of [
    NOW - 1, NOW, NaN, Infinity, -Infinity
  ]) {
    assert.equal(
      guard.consume(
        attempt,
        session('farcaster', expiresAt),
        NOW
      ),
      false
    );
  }
});

test('reject fabricated attempt token', () => {
  const guard = new ActivationGuard();
  const attempt = guard.begin('farcaster');

  assert.equal(
    guard.consume({ ...attempt }, session(), NOW),
    false
  );

  assert.equal(
    guard.consume(attempt, session(), NOW), true
  );
});

test('reject completion without active attempt', () => {
  const guard = new ActivationGuard();

  assert.equal(
    guard.consume(null, session(), NOW), false
  );
});

test('repeated cancellation remains safe', () => {
  const guard = new ActivationGuard();
  const attempt = guard.begin('hypersnap');

  guard.cancel();
  guard.cancel();

  assert.equal(
    guard.consume(attempt, session('hypersnap'), NOW),
    false
  );
});
