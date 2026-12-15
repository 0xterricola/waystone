import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  entryPoints: ['src/auth/farcasterPublishingSession.ts'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
  logLevel: 'silent'
});

const { bindFarcasterPublishingSession: bind } =
  await import(
    'data:text/javascript;base64,' +
    Buffer.from(compiled.outputFiles[0].text)
      .toString('base64')
  );

const NOW = Date.now();

const ADDRESS =
  '0x1234567890123456789012345678901234567890';

function fixture() {
  const session = {
    identity: {
      network: 'farcaster',
      fid: '21024'
    },
    expiresAt: NOW + 3600_000,
    key: {
      publicKey: 'public-test-key',
      challenge: 'test-challenge'
    },
    proof: {
      network: 'farcaster',
      version: 1,
      publicKey: 'public-test-key',
      challenge: 'test-challenge',
      message: 'test-message',
      signature: '0x11'
    }
  };

  let current = session;

  return {
    session,
    current: () => current,
    replace(value) { current = value; },
    bind(address = ADDRESS) {
      return bind(() => current, session, address);
    }
  };
}

test('binding preserves exact session and immutable custody',
  () => {
    const f = fixture();
    const binding = f.bind();

    assert.equal(binding.currentSession(), f.session);
    assert.equal(binding.policy.network, 'farcaster');
    assert.equal(binding.policy.custody(f.session), ADDRESS);
    assert.equal(
      binding.policy.expiresAt(f.session),
      f.session.expiresAt
    );

    assert.ok(Object.isFrozen(binding));
    assert.ok(Object.isFrozen(binding.policy));

    binding.policy.validate(f.session, NOW);
  }
);

test('same-FID replacement does not inherit authorization',
  () => {
    const f = fixture();
    const binding = f.bind();

    f.replace({ ...f.session });

    assert.equal(binding.currentSession(), undefined);

    assert.throws(() =>
      binding.policy.validate(f.session, NOW)
    );
  }
);

test('disconnected session invalidates binding', () => {
  const f = fixture();
  const binding = f.bind();

  f.replace(undefined);

  assert.equal(binding.currentSession(), undefined);
  assert.throws(() => binding.policy.custody(f.session));
});

test('in-place identity mutation invalidates binding', () => {
  const f = fixture();
  const binding = f.bind();

  f.session.identity.fid = '4167';

  assert.throws(() =>
    binding.policy.validate(f.session, NOW)
  );
});

test('proof substitution and mutation are rejected', () => {
  const a = fixture();
  const first = a.bind();

  a.session.proof = { ...a.session.proof };

  assert.throws(() =>
    first.policy.validate(a.session, NOW)
  );

  const b = fixture();
  const second = b.bind();

  b.session.proof.message = 'replacement-message';

  assert.throws(() =>
    second.policy.validate(b.session, NOW)
  );
});

test('proof and session key mismatch prevents binding', () => {
  const f = fixture();

  f.session.key.publicKey = 'different-key';

  assert.throws(() => f.bind());
});

test('session expiration cannot be extended by mutation', () => {
  const f = fixture();
  const binding = f.bind();

  assert.throws(() =>
    binding.policy.validate(
      f.session,
      f.session.expiresAt
    )
  );

  f.session.expiresAt += 3600_000;

  assert.throws(() =>
    binding.policy.validate(f.session, NOW)
  );
});

test('foreign network cannot enter Farcaster binding', () => {
  const f = fixture();

  f.session.identity.network = 'hypersnap';

  assert.throws(() => f.bind());
});

test('invalid custody and FID inputs fail closed', () => {
  for (const address of [
    '',
    '0x' + '0'.repeat(40),
    ADDRESS + '&fid=1'
  ]) {
    assert.throws(() => fixture().bind(address));
  }

  for (const fid of [
    '0',
    '01',
    '-1',
    '18446744073709551616',
    '21024&fid=1'
  ]) {
    const f = fixture();
    f.session.identity.fid = fid;

    assert.throws(() => f.bind());
  }
});
