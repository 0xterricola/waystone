import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  entryPoints: ['src/auth/publishingSelection.ts'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
  logLevel: 'silent'
});

const {
  selectPublishingNetwork,
  resolvePublishingSelection
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const NOW = 1800000000000;
const FID = '21024';

function session(network) {
  return {
    identity: { network, fid: FID },
    expiresAt: NOW + 3600000
  };
}

function fixture() {
  const hypersnap = session('hypersnap');
  const farcaster = session('farcaster');

  return {
    hypersnap,
    farcaster,
    state: {
      primary: 'hypersnap',
      accounts: { hypersnap, farcaster }
    }
  };
}

test('publishing selection never inherits primary identity', () => {
  const { state } = fixture();

  assert.deepEqual(
    resolvePublishingSelection(null, state, NOW),
    { kind: 'unselected' }
  );
});

test('publishing selection binds the explicitly chosen session', () => {
  const { state, hypersnap } = fixture();

  const selection = selectPublishingNetwork(
    state, 'hypersnap', NOW
  );

  assert.ok(Object.isFrozen(selection));

  const resolved = resolvePublishingSelection(
    selection, state, NOW
  );

  assert.equal(resolved.kind, 'ready');
  assert.equal(resolved.network, 'hypersnap');
  assert.equal(resolved.session, hypersnap);
  assert.equal(resolved.fid, FID);
});

test('publishing selection ignores primary identity changes', () => {
  const { state, hypersnap } = fixture();

  const selection = selectPublishingNetwork(
    state, 'hypersnap', NOW
  );

  const resolved = resolvePublishingSelection(
    selection,
    { ...state, primary: 'farcaster' },
    NOW
  );

  assert.equal(resolved.kind, 'ready');
  assert.equal(resolved.session, hypersnap);
});

test('publishing selection cannot bypass the Farcaster release gate', () => {
  const { state } = fixture();

  const selection = selectPublishingNetwork(
    state, 'farcaster', NOW
  );

  assert.deepEqual(
    resolvePublishingSelection(selection, state, NOW),
    {
      kind: 'blocked',
      network: 'farcaster',
      reason: 'native-release-gates'
    }
  );
});

test('publishing selection never falls back after disconnect', () => {
  const { state, farcaster } = fixture();

  const selection = selectPublishingNetwork(
    state, 'hypersnap', NOW
  );

  assert.deepEqual(
    resolvePublishingSelection(
      selection,
      {
        primary: 'farcaster',
        accounts: { farcaster }
      },
      NOW
    ),
    { kind: 'reselect', network: 'hypersnap' }
  );
});

test('publishing selection rejects replacement with the same FID', () => {
  const { state } = fixture();

  const selection = selectPublishingNetwork(
    state, 'hypersnap', NOW
  );

  const replacement = {
    ...state,
    accounts: {
      ...state.accounts,
      hypersnap: session('hypersnap')
    }
  };

  assert.deepEqual(
    resolvePublishingSelection(selection, replacement, NOW),
    { kind: 'reselect', network: 'hypersnap' }
  );
});

test('publishing selection rejects expired or mutated sessions', () => {
  const { state, hypersnap } = fixture();

  const selection = selectPublishingNetwork(
    state, 'hypersnap', NOW
  );

  const expected = {
    kind: 'reselect',
    network: 'hypersnap'
  };

  assert.deepEqual(
    resolvePublishingSelection(
      selection, state, hypersnap.expiresAt
    ),
    expected
  );

  hypersnap.identity.fid = '4167';

  assert.deepEqual(
    resolvePublishingSelection(selection, state, NOW),
    expected
  );

  hypersnap.identity.fid = FID;
  hypersnap.expiresAt += 3600000;

  assert.deepEqual(
    resolvePublishingSelection(selection, state, NOW),
    expected
  );
});

test('publishing selection requires explicit reselection after connecting', () => {
  const { state, farcaster } = fixture();

  const disconnected = {
    primary: 'farcaster',
    accounts: { farcaster }
  };

  const selection = selectPublishingNetwork(
    disconnected, 'hypersnap', NOW
  );

  assert.deepEqual(
    resolvePublishingSelection(
      selection, disconnected, NOW
    ),
    { kind: 'connect', network: 'hypersnap' }
  );

  assert.deepEqual(
    resolvePublishingSelection(selection, state, NOW),
    { kind: 'reselect', network: 'hypersnap' }
  );

  const fresh = selectPublishingNetwork(
    state, 'hypersnap', NOW
  );

  assert.equal(
    resolvePublishingSelection(fresh, state, NOW).kind,
    'ready'
  );
});

test('publishing selection rejects invalid network and identity data', () => {
  const { state, hypersnap } = fixture();

  assert.throws(
    () => selectPublishingNetwork(state, 'invalid', NOW),
    /Invalid publishing network/
  );

  for (const fid of [
    '0', '01', '21024&fid=1',
    '18446744073709551616'
  ]) {
    hypersnap.identity.fid = fid;

    const selection = selectPublishingNetwork(
      state, 'hypersnap', NOW
    );

    assert.equal(selection.session, undefined);
  }

  hypersnap.identity.fid = FID;
  hypersnap.identity.network = 'farcaster';

  assert.equal(
    selectPublishingNetwork(state, 'hypersnap', NOW).session,
    undefined
  );
});
