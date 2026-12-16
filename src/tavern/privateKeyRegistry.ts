import {
  identityId
} from '../auth/identity';

import {
  isAuthenticatedPrivateKeyStatement,
  type AuthenticatedPrivateKeyStatement,
  type PrivateKeyStatement
} from './privateKeyStatement';

import type {
  VerifiedTavernCredential
} from './credential';

import {
  isVerifiedTavernCredential
} from './credential';

export const MAX_PRIVATE_KEY_SESSIONS = 512;

export type PrivateKeyOutcome =
  | 'accepted'
  | 'replay'
  | 'expired'
  | 'departed'
  | 'binding-mismatch'
  | 'capacity'
  | 'closed';

export interface PrivatePeer
  extends PrivateKeyStatement {
  readonly identity: string;
  readonly validUntil: number;
}

interface Record {
  readonly digest: string;
  readonly credentialExpiresAt: number;
  peer: PrivatePeer | null;
  departed: boolean;
  conflicted: boolean;
}

function sessionId(
  account: {
    network: VerifiedTavernCredential['network'];
    fid: string;
    joinId: string;
  }
): string {
  return `${identityId(account)}:${account.joinId}`;
}

export function createPrivateKeyRegistry(
  options: {
    clock?: () => number;
    maxSessions?: number;
  } = {}
) {
  const clock = options.clock ?? Date.now;
  const capacity =
    options.maxSessions ?? MAX_PRIVATE_KEY_SESSIONS;

  if (
    !Number.isSafeInteger(capacity) ||
    capacity < 1 ||
    capacity > MAX_PRIVATE_KEY_SESSIONS
  ) {
    throw new Error('Invalid private key registry capacity');
  }

  const records = new Map<string, Record>();

  let closed = false;
  let observedTime = 0;

  function now(): number {
    const value = clock();

    if (
      !Number.isSafeInteger(value) ||
      value <= 0
    ) {
      throw new Error('Invalid private key registry clock');
    }

    observedTime = Math.max(observedTime, value);

    return observedTime;
  }

  function prune(time: number): void {
    for (const [id, record] of records) {
      if (record.credentialExpiresAt <= time) {
        records.delete(id);
      }
    }
  }

  function apply(
    frame: AuthenticatedPrivateKeyStatement,
    ownershipValidUntil: number
  ): PrivateKeyOutcome {
    if (closed) return 'closed';

    if (!isAuthenticatedPrivateKeyStatement(frame)) {
      return 'binding-mismatch';
    }

    const time = now();

    prune(time);

    const { credential, statement } = frame;

    if (
      !Number.isSafeInteger(ownershipValidUntil) ||
      ownershipValidUntil <= time ||
      credential.expiresAt <= time ||
      statement.expiresAt <= time
    ) return 'expired';

    const id = sessionId(credential);
    const existing = records.get(id);

    if (existing) {
      if (
        existing.digest !==
          credential.credentialDigest ||
        existing.credentialExpiresAt !==
          credential.expiresAt
      ) {
        return 'binding-mismatch';
      }

      if (existing.departed) return 'departed';
      if (existing.conflicted) return 'binding-mismatch';

      const previous = existing.peer;

      if (
        previous &&
        previous.encryptionPublicKey !==
          statement.encryptionPublicKey
      ) {
        // Authenticated equivocation permanently
        // disables encryption for this session.
        existing.conflicted = true;

        return 'binding-mismatch';
      }

      if (
        previous &&
        statement.issuedAt <= previous.issuedAt
      ) return 'replay';
    } else if (records.size >= capacity) {
      return 'capacity';
    }

    const peer = Object.freeze({
      ...statement,
      identity: identityId(statement),
      validUntil: Math.min(
        ownershipValidUntil,
        statement.expiresAt,
        credential.expiresAt
      )
    });

    records.set(id, {
      digest: credential.credentialDigest,
      credentialExpiresAt: credential.expiresAt,
      peer,
      departed: false,
      conflicted: false
    });

    return 'accepted';
  }

  /**
   * Internal operation. Receiver integration must
   * invoke this only after accepting a signed leave.
   */
  function depart(
    credential: VerifiedTavernCredential
  ): PrivateKeyOutcome {
    if (closed) return 'closed';

    if (!isVerifiedTavernCredential(credential)) {
      return 'binding-mismatch';
    }

    const time = now();

    prune(time);

    if (credential.expiresAt <= time) {
      return 'expired';
    }

    const id = sessionId(credential);
    const existing = records.get(id);

    if (existing) {
      if (
        existing.digest !== credential.credentialDigest
      ) return 'binding-mismatch';

      existing.departed = true;

      return 'accepted';
    }

    if (records.size >= capacity) {
      return 'capacity';
    }

    records.set(id, {
      digest: credential.credentialDigest,
      credentialExpiresAt: credential.expiresAt,
      peer: null,
      departed: true,
      conflicted: false
    });

    return 'accepted';
  }

  function getPeers(): readonly PrivatePeer[] {
    if (closed) return Object.freeze([]);

    const time = now();

    prune(time);

    const peers: PrivatePeer[] = [];

    for (const record of records.values()) {
      if (
        !record.departed &&
        !record.conflicted &&
        record.peer &&
        record.peer.validUntil > time
      ) {
        peers.push(record.peer);
      }
    }

    return Object.freeze(peers);
  }

  function close(): void {
    closed = true;
    records.clear();
  }

  return Object.freeze({
    apply,
    depart,
    getPeers,
    close
  });
}
