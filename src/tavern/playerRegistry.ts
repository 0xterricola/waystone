import {
  identityId,
  type IdentityNetwork
} from '../auth/identity';

import {
  isAuthenticatedPresenceFrame,
  type AuthenticatedPresenceFrame
} from './presenceFrame';

import {
  PRESENCE_CLOCK_SKEW
} from './protocol';

export const MAX_TRACKED_SESSIONS = 512;

export type RegistryOutcome =
  | 'accepted'
  | 'replay'
  | 'expired'
  | 'departed'
  | 'binding-mismatch'
  | 'capacity'
  | 'closed';

interface SessionRecord {
  readonly network: IdentityNetwork;
  readonly fid: string;
  readonly identity: string;
  readonly joinId: string;
  readonly credentialDigest: string;
  readonly credentialExpiresAt: number;
  readonly sequence: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly departed: boolean;
}

export interface TavernPlayer {
  readonly network: IdentityNetwork;
  readonly fid: string;
  readonly identity: string;
  readonly activeSessions: number;
  readonly lastSeenAt: number;
  readonly expiresAt: number;
}

interface RegistryOptions {
  readonly clock?: () => number;
  readonly maxSessions?: number;
}

/**
 * Accepts authenticated frames from the trusted
 * receiver verification pipeline, never raw network claims.
 */
export function createTavernPlayerRegistry(
  options: RegistryOptions = {}
) {
  const clock = options.clock ?? Date.now;

  const maxSessions =
    options.maxSessions ?? MAX_TRACKED_SESSIONS;

  if (
    !Number.isSafeInteger(maxSessions) ||
    maxSessions <= 0 ||
    maxSessions > MAX_TRACKED_SESSIONS
  ) {
    throw new Error('Invalid Tavern registry capacity');
  }

  const sessions = new Map<string, SessionRecord>();

  let closed = false;
  let observedTime = 0;

  function currentTime(): number {
    const now = clock();

    if (!Number.isSafeInteger(now) || now <= 0) {
      throw new Error('Invalid Tavern registry clock');
    }

    // Clock rollback cannot resurrect expired state.
    observedTime = Math.max(observedTime, now);

    return observedTime;
  }

  function prune(now: number): void {
    for (const [key, session] of sessions) {
      if (session.credentialExpiresAt <= now) {
        sessions.delete(key);
      }
    }
  }

  function apply(
    frame: AuthenticatedPresenceFrame,
    ownershipValidUntil = frame.credential.expiresAt
  ): RegistryOutcome {
    if (closed) return 'closed';

    if (!isAuthenticatedPresenceFrame(frame)) {
      return 'binding-mismatch';
    }

    const now = currentTime();

    prune(now);

    const { credential, statement } = frame;

    if (
      !Number.isSafeInteger(ownershipValidUntil) ||
      ownershipValidUntil <= now ||
      credential.expiresAt <= now ||
      statement.expiresAt <= now
    ) {
      return 'expired';
    }

    if (
      credential.issuedAt > now ||
      statement.issuedAt > now + PRESENCE_CLOCK_SKEW ||
      statement.issuedAt < credential.issuedAt ||
      statement.expiresAt > credential.expiresAt ||
      statement.network !== credential.network ||
      statement.fid !== credential.fid ||
      statement.publicKey !== credential.publicKey ||
      statement.joinId !== credential.joinId ||
      statement.credentialDigest !==
        credential.credentialDigest
    ) {
      return 'binding-mismatch';
    }

    const identity = identityId({
      network: statement.network,
      fid: statement.fid
    });

    const key = `${identity}:${statement.joinId}`;

    const previous = sessions.get(key);

    if (previous) {
      if (
        previous.credentialDigest !==
          credential.credentialDigest ||
        previous.credentialExpiresAt !==
          credential.expiresAt
      ) {
        return 'binding-mismatch';
      }

      if (previous.departed) {
        return 'departed';
      }

      if (
        statement.sequence <= previous.sequence ||
        statement.issuedAt < previous.issuedAt
      ) {
        return 'replay';
      }
    } else if (sessions.size >= maxSessions) {
      // Never evict unexpired replay-protection state
      // to accommodate a newly arriving session.
      return 'capacity';
    }

    sessions.set(key, Object.freeze({
      network: statement.network,
      fid: statement.fid,
      identity,
      joinId: statement.joinId,
      credentialDigest: credential.credentialDigest,
      credentialExpiresAt: credential.expiresAt,
      sequence: statement.sequence,
      issuedAt: statement.issuedAt,
      expiresAt: Math.min(
        statement.expiresAt,
        ownershipValidUntil
      ),
      departed: statement.kind === 'leave'
    }));

    return 'accepted';
  }

  function getPlayers(): readonly TavernPlayer[] {
    if (closed) return Object.freeze([]);

    const now = currentTime();

    prune(now);

    const players = new Map<string, TavernPlayer>();

    for (const session of sessions.values()) {
      if (
        session.departed ||
        session.expiresAt <= now
      ) {
        continue;
      }

      const previous = players.get(session.identity);

      players.set(
        session.identity,
        Object.freeze({
          network: session.network,
          fid: session.fid,
          identity: session.identity,
          activeSessions:
            (previous?.activeSessions ?? 0) + 1,
          lastSeenAt: Math.max(
            previous?.lastSeenAt ?? 0,
            session.issuedAt
          ),
          expiresAt: Math.max(
            previous?.expiresAt ?? 0,
            session.expiresAt
          )
        })
      );
    }

    return Object.freeze(
      Array.from(players.values()).sort((a, b) =>
        a.identity < b.identity ? -1 :
        a.identity > b.identity ? 1 : 0
      )
    );
  }

  function isSessionActive(binding: {
    readonly network: IdentityNetwork;
    readonly fid: string;
    readonly joinId: string;
    readonly credentialDigest: string;
  }): boolean {
    if (closed) return false;

    const now = currentTime();

    prune(now);

    const key =
      `${identityId(binding)}:${binding.joinId}`;

    const session = sessions.get(key);

    return (
      session !== undefined &&
      !session.departed &&
      session.expiresAt > now &&
      session.credentialExpiresAt > now &&
      session.credentialDigest ===
        binding.credentialDigest
    );
  }

  function getTrackedSessionCount(): number {
    if (closed) return 0;

    prune(currentTime());

    return sessions.size;
  }

  function close(): void {
    closed = true;
    sessions.clear();
  }

  return Object.freeze({
    apply,
    getPlayers,
    isSessionActive,
    getTrackedSessionCount,
    close
  });
}
