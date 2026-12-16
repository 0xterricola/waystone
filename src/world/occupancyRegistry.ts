import {
  identityId,
  type PlayerIdentity
} from '../auth/identity';

import {
  isAuthenticatedWorldLocation,
  type AuthenticatedWorldLocation
} from './locationFrame';

import {
  decodeDestination,
  encodeDestination,
  sameDestination,
  type WorldDestination
} from './destination';

import {
  MAX_WORLD_SESSIONS,
  WORLD_CLOCK_SKEW,
  WORLD_LOCATION_TTL
} from './protocol';

export type OccupancyOutcome =
  | 'accepted'
  | 'closed'
  | 'invalid'
  | 'expired'
  | 'ineligible'
  | 'replay'
  | 'departed'
  | 'conflict'
  | 'capacity';

export interface WorldTraveler
  extends PlayerIdentity {
  readonly joinId: string;
  readonly credentialDigest: string;
  readonly destination: WorldDestination;
  readonly sequence: number;
  readonly issuedAt: number;
  readonly validUntil: number;
}

interface SessionRecord {
  readonly credentialDigest: string;
  readonly credentialExpiresAt: number;
  readonly publicKey: string;
  readonly sequence: number;
  readonly issuedAt: number;
  readonly departed: boolean;
  readonly traveler: WorldTraveler | null;
}

interface RegistryOptions {
  readonly policy: {
    allows(destination: WorldDestination): boolean;
  };
  readonly clock?: () => number;
  readonly maxSessions?: number;
}

export function createWorldOccupancyRegistry(
  options: RegistryOptions
) {
  const clock = options.clock ?? Date.now;
  const maxSessions =
    options.maxSessions ?? MAX_WORLD_SESSIONS;

  if (
    !Number.isSafeInteger(maxSessions) ||
    maxSessions < 1 ||
    maxSessions > MAX_WORLD_SESSIONS
  ) {
    throw new Error('Invalid world registry capacity');
  }

  const records = new Map<
    string,
    SessionRecord
  >();

  let closed = false;
  let lastTime = 0;

  function currentTime(): number {
    const now = clock();

    if (
      !Number.isSafeInteger(now) ||
      now <= 0
    ) {
      throw new Error('Invalid world registry clock');
    }

    lastTime = Math.max(lastTime, now);

    return lastTime;
  }

  function prune(now: number): void {
    for (const [id, record] of records) {
      if (record.credentialExpiresAt <= now) {
        records.delete(id);
      }
    }
  }

  function apply(
    frame: AuthenticatedWorldLocation,
    ownershipValidUntil: number
  ): OccupancyOutcome {
    if (closed) return 'closed';

    if (!isAuthenticatedWorldLocation(frame)) {
      return 'invalid';
    }

    const now = currentTime();

    prune(now);

    const { credential, statement } = frame;

    if (
      !Number.isSafeInteger(ownershipValidUntil) ||
      now < credential.issuedAt ||
      credential.expiresAt <= now ||
      statement.expiresAt <= now ||
      ownershipValidUntil <= now ||
      statement.issuedAt > now + WORLD_CLOCK_SKEW ||
      statement.expiresAt - statement.issuedAt >
        WORLD_LOCATION_TTL
    ) {
      return 'expired';
    }

    const id = JSON.stringify([
      identityId(statement),
      statement.joinId
    ]);

    const previous = records.get(id);

    if (previous) {
      if (
        previous.credentialDigest !==
          credential.credentialDigest ||
        previous.publicKey !==
          credential.publicKey
      ) {
        return 'conflict';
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
    }

    const validUntil = Math.min(
      credential.expiresAt,
      statement.expiresAt,
      ownershipValidUntil
    );

    const departed =
      statement.state.kind === 'leave';

    let traveler: WorldTraveler | null = null;

    if (statement.state.kind === 'occupancy') {
      const destination = decodeDestination(
        encodeDestination(
          statement.state.destination
        )
      );

      if (
        options.policy.allows(destination) !== true
      ) {
        return 'ineligible';
      }

      traveler = Object.freeze({
        network: statement.network,
        fid: statement.fid,
        joinId: statement.joinId,
        credentialDigest:
          credential.credentialDigest,
        destination,
        sequence: statement.sequence,
        issuedAt: statement.issuedAt,
        validUntil
      });
    }

    if (
      !previous &&
      records.size >= maxSessions
    ) {
      return 'capacity';
    }

    records.set(id, Object.freeze({
      credentialDigest:
        credential.credentialDigest,
      credentialExpiresAt:
        credential.expiresAt,
      publicKey: credential.publicKey,
      sequence: statement.sequence,
      issuedAt: statement.issuedAt,
      departed,
      traveler
    }));

    return 'accepted';
  }

  function getTravelers(
    destination?: WorldDestination
  ): readonly WorldTraveler[] {
    if (closed) return Object.freeze([]);

    const now = currentTime();

    prune(now);

    const travelers: WorldTraveler[] = [];

    for (const record of records.values()) {
      const traveler = record.traveler;

      if (
        record.departed ||
        !traveler ||
        traveler.validUntil <= now
      ) {
        continue;
      }

      if (
        destination &&
        !sameDestination(
          destination,
          traveler.destination
        )
      ) {
        continue;
      }

      travelers.push(traveler);
    }

    travelers.sort((a, b) => {
      const identityA = identityId(a);
      const identityB = identityId(b);

      if (identityA !== identityB) {
        return identityA < identityB ? -1 : 1;
      }

      return a.joinId < b.joinId
        ? -1
        : a.joinId > b.joinId
          ? 1
          : 0;
    });

    return Object.freeze(travelers);
  }

  function getTrackedSessionCount(): number {
    if (closed) return 0;

    prune(currentTime());

    return records.size;
  }

  function close(): void {
    closed = true;
    records.clear();
  }

  return Object.freeze({
    apply,
    getTravelers,
    getTrackedSessionCount,
    close
  });
}
