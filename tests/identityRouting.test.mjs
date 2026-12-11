import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/auth/identityRouting.ts', import.meta.url),
  'utf8'
);

const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext
  }
});

const { routeIdentity } = await import(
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

const states = {
  guest: {
    accounts: {},
    primary: null
  },
  fcOnly: {
    accounts: { farcaster: fc },
    primary: 'farcaster'
  },
  hsOnly: {
    accounts: { hypersnap: hs },
    primary: 'hypersnap'
  },
  fcPrimary: {
    accounts: { farcaster: fc, hypersnap: hs },
    primary: 'farcaster'
  },
  hsPrimary: {
    accounts: { farcaster: fc, hypersnap: hs },
    primary: 'hypersnap'
  }
};

const statuses = [
  'supported',
  'unsupported',
  'unknown'
];

const S = 'supported';
const U = 'unsupported';
const X = 'unknown';

const F = 'selected:farcaster:primary';
const H = 'selected:hypersnap:primary';
const FS = 'selected:farcaster:secondary';
const HS = 'selected:hypersnap:secondary';

const CF = 'connect:farcaster';
const CH = 'connect:hypersnap';
const CB = 'connect:farcaster,hypersnap';

const XF = 'unknown:farcaster';
const XH = 'unknown:hypersnap';
const XB = 'unknown:farcaster,hypersnap';

const N = 'unavailable';

// Rows: Farcaster S/U/X.
// Columns: Hypersnap S/U/X.
const expected = {
  guest: [
    [CB, CF, CF],
    [CH, N, XH],
    [CH, XF, XB]
  ],
  fcOnly: [
    [F, F, F],
    [CH, N, XH],
    [XF, XF, XF]
  ],
  hsOnly: [
    [H, CF, XH],
    [H, N, XH],
    [H, XF, XH]
  ],
  fcPrimary: [
    [F, F, F],
    [HS, N, XH],
    [XF, XF, XF]
  ],
  hsPrimary: [
    [H, FS, XH],
    [H, N, XH],
    [H, XF, XH]
  ]
};

function summarize(route) {
  if (route.kind === 'selected') {
    return `${route.kind}:${route.network}:${route.priority}`;
  }

  if ('networks' in route) {
    return `${route.kind}:${route.networks.join(',')}`;
  }

  return route.kind;
}

for (const [name, state] of Object.entries(states)) {
  for (const [i, farcaster] of statuses.entries()) {
    for (const [j, hypersnap] of statuses.entries()) {
      test(
        `${name}: FC=${farcaster}, HS=${hypersnap}`,
        () => {
          const route = routeIdentity(
            state,
            { farcaster, hypersnap },
            NOW
          );

          assert.equal(
            summarize(route),
            expected[name][i][j]
          );

          if (route.kind === 'selected') {
            assert.deepEqual(
              route.identity,
              state.accounts[route.network].identity
            );

            assert.equal(
              route.identity.network,
              route.network
            );
          }
        }
      );
    }
  }
}

test('expired primary promotes active secondary', () => {
  const result = routeIdentity(
    states.fcPrimary,
    { farcaster: S, hypersnap: S },
    fc.expiresAt
  );

  assert.equal(summarize(result), H);
});

test('expired compatible account requires reconnection', () => {
  const result = routeIdentity(
    states.fcOnly,
    { farcaster: S, hypersnap: U },
    fc.expiresAt
  );

  assert.equal(summarize(result), CF);
});

test('non-finite expiration excludes session', () => {
  for (const expiresAt of [Infinity, NaN, -Infinity]) {
    const result = routeIdentity(
      {
        accounts: {
          farcaster: { ...fc, expiresAt }
        },
        primary: 'farcaster'
      },
      { farcaster: S, hypersnap: U },
      NOW
    );

    assert.equal(summarize(result), CF);
  }
});

test('mismatched session network is excluded', () => {
  const result = routeIdentity(
    {
      accounts: { farcaster: hs },
      primary: 'farcaster'
    },
    { farcaster: S, hypersnap: U },
    NOW
  );

  assert.equal(summarize(result), CF);
});

test('invalid compatibility fails closed', () => {
  const result = routeIdentity(
    states.fcPrimary,
    { farcaster: 'invalid', hypersnap: S },
    NOW
  );

  assert.equal(summarize(result), XF);
});

test('missing compatibility fails closed', () => {
  const result = routeIdentity(
    states.fcPrimary,
    { hypersnap: S },
    NOW
  );

  assert.equal(summarize(result), XF);
});

test('routing does not expose session credentials', () => {
  const state = {
    accounts: {
      farcaster: {
        ...fc,
        key: { privateKey: 'test-secret' },
        proof: 'test-proof'
      }
    },
    primary: 'farcaster'
  };

  const result = routeIdentity(
    state,
    { farcaster: S, hypersnap: U },
    NOW
  );

  assert.deepEqual(result, {
    kind: 'selected',
    identity: fc.identity,
    network: 'farcaster',
    priority: 'primary'
  });

  assert.notEqual(result.identity, fc.identity);
});

test('routing does not modify session state', () => {
  const state = Object.freeze({
    accounts: Object.freeze({ farcaster: fc, hypersnap: hs }),
    primary: 'farcaster'
  });

  routeIdentity(
    state,
    { farcaster: U, hypersnap: S },
    NOW
  );

  assert.equal(state.primary, 'farcaster');
  assert.equal(state.accounts.farcaster, fc);
  assert.equal(state.accounts.hypersnap, hs);
});
