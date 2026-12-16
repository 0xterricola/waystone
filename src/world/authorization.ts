import {
  isVerifiedWorldCredential,
  decodeWorldCredential,
  type VerifiedWorldCredential
} from './credential';

import {
  decodeDestination,
  encodeDestination,
  type WorldDestination
} from './destination';

import {
  signWorldLocation,
  verifyWorldLocation,
  type WorldLocationStatement,
  type WorldLocationState
} from './locationStatement';

import {
  encodeWorldLocationFrame
} from './locationFrame';

import {
  WORLD_LOCATION_TTL
} from './protocol';

export interface WorldAuthorization {
  readonly credential: VerifiedWorldCredential;

  signOccupancy(
    destination: WorldDestination
  ): Promise<Uint8Array>;

  signDeparture(): Promise<Uint8Array>;

  isActive(): boolean;
  dispose(): void;
}

interface AuthorizationContext {
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
  readonly clock: () => number;

  readonly policy: {
    allows(destination: WorldDestination): boolean;
  };
}

// One local signing authority per credential digest.
// Retain issuance records through credential expiration.
const issuedAuthorities = new Map<string, number>();
const MAX_ISSUED_AUTHORITIES = 512;

let issuanceTime = 0;

function reserveAuthority(
  credential: VerifiedWorldCredential,
  now: number
): void {
  issuanceTime = Math.max(issuanceTime, now);

  for (const [digest, expiration] of issuedAuthorities) {
    if (expiration <= issuanceTime) {
      issuedAuthorities.delete(digest);
    }
  }

  if (
    credential.expiresAt <= issuanceTime ||
    issuedAuthorities.has(credential.credentialDigest) ||
    issuedAuthorities.size >= MAX_ISSUED_AUTHORITIES
  ) {
    throw new Error('World authority issuance unavailable');
  }

  issuedAuthorities.set(
    credential.credentialDigest,
    credential.expiresAt
  );
}

export async function createWorldAuthorization(
  credential: VerifiedWorldCredential,
  privateKey: CryptoKey,
  credentialBytes: Uint8Array,
  context: AuthorizationContext
): Promise<WorldAuthorization> {
  const {
    signal,
    isCurrent,
    clock,
    policy
  } = context;

  signal.throwIfAborted();

  const initialTime = clock();

  if (
    !isVerifiedWorldCredential(credential) ||
    !Number.isSafeInteger(initialTime) ||
    initialTime < credential.issuedAt ||
    initialTime >= credential.expiresAt ||
    isCurrent() !== true ||
    privateKey.extractable ||
    privateKey.type !== 'private' ||
    privateKey.algorithm.name !== 'ECDSA' ||
    !privateKey.usages.includes('sign')
  ) {
    throw new Error('Invalid World authorization');
  }

  const bytes = new Uint8Array(credentialBytes);

  const decoded = decodeWorldCredential(
    bytes,
    initialTime
  );

  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest('SHA-256', bytes)
    ),
    byte => byte.toString(16).padStart(2, '0')
  ).join('');

  signal.throwIfAborted();

  if (
    digest !== credential.credentialDigest ||
    decoded.network !== credential.network ||
    decoded.fid !== credential.fid ||
    decoded.publicKey !== credential.publicKey ||
    decoded.joinId !== credential.joinId ||
    decoded.issuedAt !== credential.issuedAt ||
    decoded.expiresAt !== credential.expiresAt ||
    isCurrent() !== true
  ) {
    throw new Error('World authorization binding mismatch');
  }

  let key: CryptoKey | null = privateKey;
  let sequence = 0;
  let lastTime = initialTime;
  let signing = false;
  let departed = false;
  let disposed = false;

  const remaining = credential.expiresAt - clock();

  if (remaining <= 0) {
    throw new Error('World authorization expired');
  }

  const expiration = AbortSignal.timeout(remaining);

  function dispose(): void {
    if (disposed) return;

    disposed = true;
    key = null;
    bytes.fill(0);

    signal.removeEventListener('abort', dispose);

    expiration.removeEventListener(
      'abort',
      dispose
    );
  }

  signal.addEventListener('abort', dispose, {
    once: true
  });

  expiration.addEventListener('abort', dispose, {
    once: true
  });

  function requireCurrent(): number {
    const now = clock();

    if (
      disposed ||
      signal.aborted ||
      expiration.aborted ||
      !Number.isSafeInteger(now) ||
      now < credential.issuedAt ||
      now >= credential.expiresAt ||
      isCurrent() !== true ||
      key === null
    ) {
      dispose();

      throw new Error(
        'World authorization inactive'
      );
    }

    lastTime = Math.max(lastTime, now);

    return lastTime;
  }

  function isActive(): boolean {
    try {
      requireCurrent();

      return !departed;
    } catch {
      return false;
    }
  }

  async function sign(
    state: WorldLocationState
  ): Promise<Uint8Array> {
    const now = requireCurrent();

    if (
      departed ||
      signing ||
      !Number.isSafeInteger(sequence)
    ) {
      throw new Error(
        'World signing unavailable'
      );
    }

    const signingKey = key;

    if (!signingKey) {
      throw new Error('World signing key unavailable');
    }

    const statement: WorldLocationStatement = {
      network: credential.network,
      fid: credential.fid,
      publicKey: credential.publicKey,
      joinId: credential.joinId,
      credentialDigest:
        credential.credentialDigest,
      sequence: sequence++,
      issuedAt: now,
      expiresAt: Math.min(
        now + WORLD_LOCATION_TTL,
        credential.expiresAt
      ),
      state
    };

    signing = true;

    try {
      const signed = await signWorldLocation(
        statement,
        signingKey,
        now
      );

      requireCurrent();

      await verifyWorldLocation(
        signed,
        requireCurrent()
      );

      const current = requireCurrent();

      const frame = encodeWorldLocationFrame(
        bytes,
        signed,
        current
      );

      if (state.kind === 'leave') {
        departed = true;
        dispose();
      }

      return frame;
    } catch (error) {
      dispose();

      throw error;
    } finally {
      signing = false;
    }
  }

  async function signOccupancy(
    destination: WorldDestination
  ): Promise<Uint8Array> {
    requireCurrent();

    const snapshot = decodeDestination(
      encodeDestination(destination)
    );

    if (policy.allows(snapshot) !== true) {
      throw new Error(
        'Ineligible World destination'
      );
    }

    return sign(Object.freeze({
      kind: 'occupancy',
      destination: snapshot
    }));
  }

  async function signDeparture():
    Promise<Uint8Array> {
    return sign(Object.freeze({
      kind: 'leave',
      destination: null
    }));
  }

  // Revalidate after asynchronous initialization.
  try {
    const now = requireCurrent();

    reserveAuthority(credential, now);
  } catch (error) {
    dispose();
    throw error;
  }

  return Object.freeze({
    credential,
    signOccupancy,
    signDeparture,
    isActive,
    dispose
  });
}
