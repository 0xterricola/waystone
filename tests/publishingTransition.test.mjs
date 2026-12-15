import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  entryPoints: ['src/ui/publishingTransition.ts'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
  logLevel: 'silent'
});

const {
  publishingBindingChanged,
  isAuthorizationContextCurrent,
  isCurrentPublishingOperation
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

function context() {
  return {
    session: {},
    selection: {},
    profileVisible: true
  };
}

test('authorization requires the committed visible selection', () => {
  const expected = context();

  assert.equal(
    isAuthorizationContextCurrent(
      expected, { ...expected }
    ),
    true
  );
});

test('stale authorization cannot adopt a replacement session', () => {
  const expected = context();

  assert.equal(
    isAuthorizationContextCurrent(
      expected,
      { ...expected, session: {} }
    ),
    false
  );
});

test('reselecting the same session invalidates the previous binding', () => {
  const expected = context();

  const current = {
    ...expected,
    selection: {}
  };

  assert.equal(
    publishingBindingChanged(expected, current),
    true
  );

  assert.equal(
    isAuthorizationContextCurrent(expected, current),
    false
  );
});

test('closing the profile blocks approval without changing binding', () => {
  const expected = context();

  const current = {
    ...expected,
    profileVisible: false
  };

  assert.equal(
    publishingBindingChanged(expected, current),
    false
  );

  assert.equal(
    isAuthorizationContextCurrent(expected, current),
    false
  );

  assert.equal(
    isAuthorizationContextCurrent(current, expected),
    false
  );
});

test('missing identity or selection cannot authorize', () => {
  for (const invalid of [
    { ...context(), session: undefined },
    { ...context(), selection: null }
  ]) {
    assert.equal(
      isAuthorizationContextCurrent(invalid, invalid),
      false
    );
  }
});

test('switching to blocked network invalidates authorization context', () => {
  const expected = context();

  const current = {
    session: undefined,
    selection: null,
    profileVisible: true
  };

  assert.equal(
    publishingBindingChanged(expected, current),
    true
  );

  assert.equal(
    isAuthorizationContextCurrent(expected, current),
    false
  );
});

test('only the current non-aborted operation owns QR callbacks', () => {
  const first = new AbortController();
  const second = new AbortController();

  assert.equal(
    isCurrentPublishingOperation(
      { controller: first }, first.signal
    ),
    true
  );

  assert.equal(
    isCurrentPublishingOperation(
      { controller: second }, first.signal
    ),
    false
  );

  assert.equal(
    isCurrentPublishingOperation(null, first.signal),
    false
  );

  first.abort();

  assert.equal(
    isCurrentPublishingOperation(
      { controller: first }, first.signal
    ),
    false
  );

  assert.equal(second.signal.aborted, false);
});

test('late QR failure cannot cancel a subsequent operation', async () => {
  const first = new AbortController();
  const second = new AbortController();

  let pending = { controller: first };

  let rejectQr;

  const qr = new Promise((_, reject) => {
    rejectQr = reject;
  });

  const completion = qr.catch(() => {
    if (isCurrentPublishingOperation(
      pending, first.signal
    )) {
      pending.controller.abort();
    }
  });

  pending = { controller: second };

  rejectQr(new Error('Delayed synthetic QR failure'));

  await completion;

  assert.equal(second.signal.aborted, false);
});
