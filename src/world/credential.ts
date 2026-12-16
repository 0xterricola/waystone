import {
  canonicalCredentialFields,
  encodeSessionCredential,
  decodeSessionCredential,
  MAX_CREDENTIAL_BYTES,
  type SessionCredential
} from '../auth/sessionCredential';

import {
  WORLD_AUDIENCE,
  WORLD_CONTENT_TOPIC,
  WORLD_VERSION
} from './protocol';

export {
  MAX_CREDENTIAL_AGE,
  MAX_CREDENTIAL_BYTES
} from '../auth/sessionCredential';

export const WORLD_CREDENTIAL_DOMAIN =
  'waystone:world:credential';

const WORLD_SCOPE = Object.freeze({
  domain: WORLD_CREDENTIAL_DOMAIN,
  version: WORLD_VERSION,
  audience: WORLD_AUDIENCE,
  topic: WORLD_CONTENT_TOPIC
});

export type WorldCredential = SessionCredential;

export type WorldOwnershipBinding = Readonly<
  Pick<
    WorldCredential,
    'network' | 'fid' | 'publicKey' |
    'joinId' | 'issuedAt' | 'expiresAt'
  >
>;

/**
 * Trusted verifier of World-specific account ownership
 * proofs. Tavern ownership proofs are not sufficient.
 */
export type VerifyWorldOwnership = (
  credential: WorldCredential,
  signal: AbortSignal
) => Promise<WorldOwnershipBinding>;

const verifiedBrand: unique symbol =
  Symbol('verified-world-credential');

export interface VerifiedWorldCredential
  extends WorldOwnershipBinding {
  readonly credentialDigest: string;
  readonly [verifiedBrand]: true;
}

const verifiedCredentials =
  new WeakSet<VerifiedWorldCredential>();

export function isVerifiedWorldCredential(
  value: unknown
): value is VerifiedWorldCredential {
  return (
    typeof value === 'object' &&
    value !== null &&
    verifiedCredentials.has(
      value as VerifiedWorldCredential
    )
  );
}

export function encodeWorldCredential(
  credential: WorldCredential,
  now = Date.now()
): Uint8Array {
  return encodeSessionCredential(
    credential,
    WORLD_SCOPE,
    now
  );
}

export function decodeWorldCredential(
  payload: Uint8Array,
  now = Date.now()
): WorldCredential {
  return decodeSessionCredential(
    payload,
    WORLD_SCOPE,
    now
  );
}

export async function verifyWorldCredential(
  payload: Uint8Array,
  verifyOwnership: VerifyWorldOwnership,
  signal: AbortSignal,
  clock: () => number = Date.now
): Promise<VerifiedWorldCredential> {
  signal.throwIfAborted();

  if (
    !(payload instanceof Uint8Array) ||
    payload.byteLength === 0 ||
    payload.byteLength > MAX_CREDENTIAL_BYTES
  ) {
    throw new Error('Invalid world credential size');
  }

  const snapshot = new Uint8Array(payload);

  const credential = decodeWorldCredential(
    snapshot,
    clock()
  );

  const digest = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      snapshot
    )
  );

  const credentialDigest = Array.from(
    digest,
    byte => byte.toString(16).padStart(2, '0')
  ).join('');

  signal.throwIfAborted();

  const binding = await verifyOwnership(
    credential,
    signal
  );

  signal.throwIfAborted();

  canonicalCredentialFields(
    credential,
    clock(),
    WORLD_SCOPE
  );

  if (
    binding.network !== credential.network ||
    binding.fid !== credential.fid ||
    binding.publicKey !== credential.publicKey ||
    binding.joinId !== credential.joinId ||
    binding.issuedAt !== credential.issuedAt ||
    binding.expiresAt !== credential.expiresAt
  ) {
    throw new Error('World credential binding mismatch');
  }

  const verified = Object.freeze({
    network: credential.network,
    fid: credential.fid,
    publicKey: credential.publicKey,
    joinId: credential.joinId,
    issuedAt: credential.issuedAt,
    expiresAt: credential.expiresAt,
    credentialDigest,
    [verifiedBrand]: true as const
  });

  verifiedCredentials.add(verified);

  return verified;
}
