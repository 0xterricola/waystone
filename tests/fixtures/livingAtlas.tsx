import {
  installFixtureWallet
} from './livingAtlasWallet';

import {
  StrictMode,
  useState
} from 'react';

import { createRoot } from 'react-dom/client';

import LivingAtlas from '../../src/ui/LivingAtlas';

import type {
  IdentitySession
} from '../../src/auth/playerSessions';

import type {
  IdentityNetwork
} from '../../src/auth/identity';

import type {
  WorldNavigation
} from '../../src/world/navigation';

type Accounts = Partial<
  Record<IdentityNetwork, IdentitySession>
>;

const parameters = new URLSearchParams(
  window.location.search
);

const nativeFixture = parameters.has('native');

if (nativeFixture) {
  installFixtureWallet();
}

const accountsFixture: Accounts = {
  hypersnap: {
    identity: {
      network: 'hypersnap',
      fid: parameters.get('fid') ?? '21034'
    },
    expiresAt: Date.now() + 600000
  },
  farcaster: {
    identity: {
      network: 'farcaster',
      fid: '21035'
    },
    expiresAt: Date.now() + 600000
  }
};

function Fixture() {
  const [accounts, setAccounts] =
    useState<Accounts>(accountsFixture);

  const [navigation, setNavigation] =
    useState<WorldNavigation>({
      kind: 'atlas'
    });

  return (
    <>
      <button onClick={() => setAccounts({})}>
        Fixture disconnect accounts
      </button>

      <button onClick={() =>
        setAccounts(accountsFixture)
      }>
        Fixture restore accounts
      </button>

      <button onClick={() =>
        setNavigation({kind: 'tavern'})
      }>
        Fixture enter Tavern
      </button>

      <button onClick={() =>
        setNavigation({kind: 'atlas'})
      }>
        Fixture return Atlas
      </button>

      <button onClick={() =>
        setNavigation({
          kind: 'personal',
          identity: {
            network: 'farcaster',
            fid: '42'
          }
        })
      }>
        Fixture enter Personal World
      </button>

      <LivingAtlas
        accounts={accounts}
        navigation={navigation}
        canJoin={navigation.kind === 'atlas'}
      />
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Fixture />
  </StrictMode>
);
