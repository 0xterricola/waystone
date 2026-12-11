import type {
  IdentityNetwork,
  PlayerIdentity
} from './identity';

import type {
  IdentitySession,
  PlayerSessions
} from './playerSessions';

export type Compatibility =
  | 'supported'
  | 'unsupported'
  | 'unknown';

export type NetworkCompatibility = Readonly<
  Record<IdentityNetwork, Compatibility>
>;

export type IdentityRoute =
  | {
      kind: 'selected';
      identity: PlayerIdentity;
      network: IdentityNetwork;
      priority: 'primary' | 'secondary';
    }
  | {
      kind: 'connect';
      networks: IdentityNetwork[];
    }
  | {
      kind: 'unknown';
      networks: IdentityNetwork[];
    }
  | {
      kind: 'unavailable';
    };

const NETWORKS = ['farcaster', 'hypersnap'] as const;

export function routeIdentity<T extends IdentitySession>(
  state: PlayerSessions<T>,
  compatibility: NetworkCompatibility,
  now = Date.now()
): IdentityRoute {
  const connected = NETWORKS.filter(network => {
    const session = state.accounts[network];

    return !!session &&
      session.identity.network === network &&
      Number.isFinite(session.expiresAt) &&
      session.expiresAt > now;
  });

  const primary =
    state.primary && connected.includes(state.primary)
      ? state.primary
      : connected[0];

  const ordered = primary
    ? [
        primary,
        ...connected.filter(network => network !== primary)
      ]
    : [];

  for (const network of ordered) {
    const support = compatibility[network];

    if (support === 'supported') {
      return {
        kind: 'selected',
        identity: {
          ...state.accounts[network]!.identity
        },
        network,
        priority: network === primary
          ? 'primary'
          : 'secondary'
      };
    }

    if (support !== 'unsupported') {
      return {
        kind: 'unknown',
        networks: [network]
      };
    }
  }

  const connectable = NETWORKS.filter(network =>
    !connected.includes(network) &&
    compatibility[network] === 'supported'
  );

  if (connectable.length) {
    return {
      kind: 'connect',
      networks: connectable
    };
  }

  const unknown = NETWORKS.filter(network =>
    compatibility[network] !== 'supported' &&
    compatibility[network] !== 'unsupported'
  );

  if (unknown.length) {
    return {
      kind: 'unknown',
      networks: unknown
    };
  }

  return { kind: 'unavailable' };
}
