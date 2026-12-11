import type {
  IdentityNetwork,
  PlayerIdentity
} from './identity';

export interface IdentitySession {
  identity: PlayerIdentity;
  expiresAt: number;
}

export interface PlayerSessions<T extends IdentitySession> {
  readonly accounts: Readonly<
    Partial<Record<IdentityNetwork, T>>
  >;
  readonly primary: IdentityNetwork | null;
}

const NETWORKS = ['farcaster', 'hypersnap'] as const;

export function emptyPlayerSessions<
  T extends IdentitySession
>(): PlayerSessions<T> {
  return { accounts: {}, primary: null };
}

function isActive(
  session: IdentitySession | undefined,
  now: number
): boolean {
  return !!session &&
    Number.isFinite(session.expiresAt) &&
    session.expiresAt > now;
}

export function expirePlayerSessions<
  T extends IdentitySession
>(
  state: PlayerSessions<T>,
  now = Date.now()
): PlayerSessions<T> {
  const accounts = { ...state.accounts };
  let changed = false;

  for (const network of NETWORKS) {
    if (accounts[network] &&
        !isActive(accounts[network], now)) {
      delete accounts[network];
      changed = true;
    }
  }

  const primary =
    state.primary && accounts[state.primary]
      ? state.primary
      : NETWORKS.find(network => !!accounts[network]) ?? null;

  if (!changed && primary === state.primary) {
    return state;
  }

  return { accounts, primary };
}

export function connectPlayerSession<
  T extends IdentitySession
>(
  state: PlayerSessions<T>,
  session: T,
  now = Date.now()
): PlayerSessions<T> {
  const current = expirePlayerSessions(state, now);
  const network = session.identity.network;

  if (!NETWORKS.includes(network) ||
      !isActive(session, now)) {
    throw new Error('Invalid or expired identity session');
  }

  return {
    accounts: {
      ...current.accounts,
      [network]: session
    },
    primary: current.primary ?? network
  };
}

export function disconnectPlayerSession<
  T extends IdentitySession
>(
  state: PlayerSessions<T>,
  network: IdentityNetwork,
  now = Date.now()
): PlayerSessions<T> {
  const current = expirePlayerSessions(state, now);

  if (!current.accounts[network]) return current;

  const accounts = { ...current.accounts };
  delete accounts[network];

  return {
    accounts,
    primary:
      current.primary === network
        ? NETWORKS.find(n => !!accounts[n]) ?? null
        : current.primary
  };
}

export function setPrimaryIdentity<
  T extends IdentitySession
>(
  state: PlayerSessions<T>,
  network: IdentityNetwork,
  now = Date.now()
): PlayerSessions<T> {
  const current = expirePlayerSessions(state, now);

  if (!current.accounts[network]) {
    throw new Error('Identity is not connected');
  }

  if (current.primary === network) return current;

  return { ...current, primary: network };
}

export function secondaryIdentity<
  T extends IdentitySession
>(
  state: PlayerSessions<T>,
  now = Date.now()
): IdentityNetwork | null {
  const current = expirePlayerSessions(state, now);

  return NETWORKS.find(network =>
    network !== current.primary &&
    !!current.accounts[network]
  ) ?? null;
}
