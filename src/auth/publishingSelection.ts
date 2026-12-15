import {
  identityId,
  type IdentityNetwork
} from './identity';

import type {
  IdentitySession,
  PlayerSessions
} from './playerSessions';

export interface PublishingSelection<
  T extends IdentitySession
> {
  readonly network: IdentityNetwork;
  readonly session: T | undefined;
  readonly fid: string | null;
  readonly expiresAt: number | null;
}

export type PublishingSelectionState<
  T extends IdentitySession
> =
  | { readonly kind: 'unselected' }
  | {
      readonly kind: 'blocked';
      readonly network: 'farcaster';
      readonly reason: 'native-release-gates';
    }
  | {
      readonly kind: 'connect';
      readonly network: IdentityNetwork;
    }
  | {
      readonly kind: 'reselect';
      readonly network: IdentityNetwork;
    }
  | {
      readonly kind: 'ready';
      readonly network: 'hypersnap';
      readonly session: T;
      readonly fid: string;
    };

function activeSession<T extends IdentitySession>(
  sessions: PlayerSessions<T>,
  network: IdentityNetwork,
  now: number
): T | undefined {
  const session = sessions.accounts[network];

  if (
    !session ||
    session.identity.network !== network ||
    typeof session.identity.fid !== 'string' ||
    !Number.isSafeInteger(now) ||
    now <= 0 ||
    !Number.isSafeInteger(session.expiresAt) ||
    session.expiresAt <= now
  ) {
    return undefined;
  }

  try {
    identityId(session.identity);
  } catch {
    return undefined;
  }

  return session;
}

// Selection is explicit and independent of primary identity.
// It does not grant authorization or verify custody ownership.
export function selectPublishingNetwork<
  T extends IdentitySession
>(
  sessions: PlayerSessions<T>,
  network: IdentityNetwork,
  now = Date.now()
): PublishingSelection<T> {
  if (network !== 'hypersnap' &&
      network !== 'farcaster') {
    throw new Error('Invalid publishing network');
  }

  const session = activeSession(sessions, network, now);

  return Object.freeze({
    network,
    session,
    fid: session?.identity.fid ?? null,
    expiresAt: session?.expiresAt ?? null
  });
}

export function resolvePublishingSelection<
  T extends IdentitySession
>(
  selection: PublishingSelection<T> | null,
  sessions: PlayerSessions<T>,
  now = Date.now()
): PublishingSelectionState<T> {
  if (!selection) {
    return { kind: 'unselected' };
  }

  const network = selection.network;

  // Intentional release gate. No runtime preference,
  // identity switch or fallback can enable Farcaster.
  if (network === 'farcaster') {
    return {
      kind: 'blocked',
      network,
      reason: 'native-release-gates'
    };
  }

  if (network !== 'hypersnap') {
    throw new Error('Invalid publishing network');
  }

  const current = activeSession(sessions, network, now);

  if (!selection.session && !current) {
    return { kind: 'connect', network };
  }

  if (
    !current ||
    current !== selection.session ||
    current.identity.fid !== selection.fid ||
    current.expiresAt !== selection.expiresAt
  ) {
    return { kind: 'reselect', network };
  }

  return {
    kind: 'ready',
    network,
    session: current,
    fid: current.identity.fid
  };
}
