import {
  verifyAuthenticatedPresence,
  type VerifiedTavernCredential
} from './credential';

import {
  signPresenceStatement,
  type PresenceKind
} from './presenceStatement';

import { PRESENCE_TTL } from './protocol';

export interface TavernAuthorization {
  readonly credential: VerifiedTavernCredential;

  copyCredentialBytes(): Uint8Array;

  signPresence(kind: PresenceKind): Promise<Uint8Array>;

  isActive(): boolean;

  dispose(): void;
}

interface AuthorizationContext {
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
  readonly clock: () => number;
}

export function createTavernAuthorization(
  credential: VerifiedTavernCredential,
  privateKey: CryptoKey,
  credentialBytes: Uint8Array,
  context: AuthorizationContext
): TavernAuthorization {
  const { signal, isCurrent, clock } = context;

  signal.throwIfAborted();

  const now = clock();

  if (
    !Number.isSafeInteger(now) ||
    now < credential.issuedAt ||
    now >= credential.expiresAt ||
    isCurrent() !== true ||
    privateKey.extractable ||
    privateKey.type !== 'private'
  ) {
    throw new Error('Invalid Tavern authorization context');
  }

  const bytes = new Uint8Array(credentialBytes);

  const lifetime = new AbortController();

  const expiration = AbortSignal.timeout(
    credential.expiresAt - now
  );

  let key: CryptoKey | null = privateKey;
  let sequence = 0;
  let disposed = false;
  let signing = false;

  function dispose(): void {
    if (disposed) return;

    disposed = true;
    key = null;

    bytes.fill(0);

    lifetime.abort();

    signal.removeEventListener('abort', dispose);
    expiration.removeEventListener('abort', dispose);
  }

  signal.addEventListener('abort', dispose, {
    once: true
  });

  expiration.addEventListener('abort', dispose, {
    once: true
  });

  function requireCurrent(): number {
    if (disposed) {
      throw new Error('Tavern authorization disposed');
    }

    const now = clock();

    if (
      signal.aborted ||
      expiration.aborted ||
      !Number.isSafeInteger(now) ||
      now < credential.issuedAt ||
      now >= credential.expiresAt ||
      isCurrent() !== true
    ) {
      dispose();

      throw new Error(
        'Tavern authorization expired or changed'
      );
    }

    return now;
  }

  function copyCredentialBytes(): Uint8Array {
    requireCurrent();

    return new Uint8Array(bytes);
  }

  function isActive(): boolean {
    try {
      requireCurrent();
      return true;
    } catch {
      dispose();
      return false;
    }
  }

  async function signPresence(
    kind: PresenceKind
  ): Promise<Uint8Array> {
    const issuedAt = requireCurrent();

    if (
      signing ||
      !key ||
      !Number.isSafeInteger(sequence)
    ) {
      throw new Error('Tavern signing unavailable');
    }

    if (
      (
        kind !== 'join' &&
        kind !== 'heartbeat' &&
        kind !== 'leave'
      ) ||
      (kind === 'join' && sequence !== 0) ||
      (kind !== 'join' && sequence === 0)
    ) {
      throw new Error('Invalid Tavern presence transition');
    }

    signing = true;

    try {
      const payload = await signPresenceStatement({
        network: credential.network,
        fid: credential.fid,
        publicKey: credential.publicKey,
        credentialDigest:
          credential.credentialDigest,
        joinId: credential.joinId,
        sequence,
        issuedAt,
        expiresAt: Math.min(
          issuedAt + PRESENCE_TTL,
          credential.expiresAt
        ),
        kind
      }, key, issuedAt);

      requireCurrent();

      // Independently validate the generated signature
      // against the authorization credential.
      await verifyAuthenticatedPresence(
        payload,
        credential,
        lifetime.signal,
        clock
      );

      requireCurrent();

      sequence++;

      if (kind === 'leave') {
        dispose();
      }

      return payload;
    } catch (error) {
      dispose();
      throw error;
    } finally {
      signing = false;
    }
  }

  return Object.freeze({
    credential,
    copyCredentialBytes,
    signPresence,
    isActive,
    dispose
  });
}
