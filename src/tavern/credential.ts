import {
  verifyConversationStatement,
  type ConversationStatement
} from './conversationStatement';

import {
  canonicalCredentialFields,
  encodeSessionCredential,
  decodeSessionCredential,
  MAX_CREDENTIAL_BYTES,
  type SessionCredential
} from '../auth/sessionCredential';

export {
  MAX_CREDENTIAL_AGE,
  MAX_CREDENTIAL_BYTES
} from '../auth/sessionCredential';

import {
  TAVERN_AUDIENCE,
  TAVERN_CONTENT_TOPIC
} from './protocol';

import {
  verifyPresenceStatement,
  type PresenceStatement
} from './presenceStatement';

export const CREDENTIAL_DOMAIN =
  'waystone:tavern:credential';

export const CREDENTIAL_VERSION = 1;

export type TavernCredential = SessionCredential;
export type OwnershipBinding = Readonly<
  Pick<
    TavernCredential,
    'network' | 'fid' | 'publicKey' | 'joinId' |
    'issuedAt' | 'expiresAt'
  >
>;

/**
 * Trusted network-specific verifier.
 *
 * Must independently verify the wallet signature,
 * account ownership, audience, key challenge and
 * credential lifetime.
 *
 * Returning unverified claims is not permitted.
 */
export type VerifyOwnership = (
  credential: TavernCredential,
  signal: AbortSignal
) => Promise<OwnershipBinding>;

const verifiedBrand: unique symbol =
  Symbol('verified-tavern-credential');

export interface VerifiedTavernCredential
  extends OwnershipBinding {
  readonly credentialDigest: string;
  readonly [verifiedBrand]: true;
}

const verifiedCredentials =
  new WeakSet<VerifiedTavernCredential>();

export function isVerifiedTavernCredential(
  value: VerifiedTavernCredential
): boolean {
  return verifiedCredentials.has(value);
}

const TAVERN_SCOPE = Object.freeze({
  domain: CREDENTIAL_DOMAIN,
  version: CREDENTIAL_VERSION,
  audience: TAVERN_AUDIENCE,
  topic: TAVERN_CONTENT_TOPIC
});

function hex(bytes: Uint8Array): string {
  return Array.from(
    bytes,
    byte => byte.toString(16).padStart(2, '0')
  ).join('');
}

function canonicalFields(
  credential: TavernCredential,
  now: number
) {
  return canonicalCredentialFields(
    credential, now, TAVERN_SCOPE
  );
}

export function encodeTavernCredential(
  credential: TavernCredential,
  now = Date.now()
): Uint8Array {
  return encodeSessionCredential(
    credential, TAVERN_SCOPE, now
  );
}

export function decodeTavernCredential(
  payload: Uint8Array,
  now = Date.now()
): TavernCredential {
  return decodeSessionCredential(
    payload, TAVERN_SCOPE, now
  );
}

export async function verifyTavernCredential(
  payload: Uint8Array,
  verifyOwnership: VerifyOwnership,
  signal: AbortSignal,
  clock: () => number = Date.now
): Promise<VerifiedTavernCredential> {
  signal.throwIfAborted();

  if (
    !(payload instanceof Uint8Array) ||
    payload.byteLength === 0 ||
    payload.byteLength > MAX_CREDENTIAL_BYTES
  ) {
    throw new Error('Invalid Tavern credential size');
  }

  const snapshot = new Uint8Array(payload);

  const credential = decodeTavernCredential(
    snapshot,
    clock()
  );

  const credentialDigest = hex(new Uint8Array(
    await crypto.subtle.digest('SHA-256', snapshot)
  ));

  signal.throwIfAborted();

  const binding = await verifyOwnership(
    credential,
    signal
  );

  signal.throwIfAborted();

  canonicalFields(credential, clock());

  if (
    binding.network !== credential.network ||
    binding.fid !== credential.fid ||
    binding.publicKey !== credential.publicKey ||
    binding.joinId !== credential.joinId ||
    binding.issuedAt !== credential.issuedAt ||
    binding.expiresAt !== credential.expiresAt
  ) {
    throw new Error('Verified credential binding mismatch');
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

export async function verifyAuthenticatedPresence(
  payload: Uint8Array,
  credential: VerifiedTavernCredential,
  signal: AbortSignal,
  clock: () => number = Date.now
): Promise<PresenceStatement> {
  signal.throwIfAborted();

  if (!isVerifiedTavernCredential(credential)) {
    throw new Error('Unverified Tavern credential');
  }

  const statement = await verifyPresenceStatement(
    payload,
    clock()
  );

  signal.throwIfAborted();

  const now = clock();

  if (
    !Number.isSafeInteger(now) ||
    now <= 0 ||
    credential.expiresAt <= now ||
    statement.expiresAt <= now ||
    statement.network !== credential.network ||
    statement.fid !== credential.fid ||
    statement.publicKey !== credential.publicKey ||
    statement.joinId !== credential.joinId ||
    statement.credentialDigest !==
      credential.credentialDigest ||
    statement.issuedAt < credential.issuedAt ||
    statement.expiresAt > credential.expiresAt
  ) {
    throw new Error('Presence credential mismatch or expiration');
  }

  return statement;
}


export async function verifyAuthenticatedConversation(
  payload: Uint8Array,
  credential: VerifiedTavernCredential,
  signal: AbortSignal,
  clock: () => number = Date.now
): Promise<ConversationStatement> {
  signal.throwIfAborted();

  if (!isVerifiedTavernCredential(credential)) {
    throw new Error('Unverified Tavern credential');
  }

  const statement = await verifyConversationStatement(
    payload,
    clock()
  );

  signal.throwIfAborted();

  const now = clock();

  if (
    !Number.isSafeInteger(now) ||
    now < credential.issuedAt ||
    credential.expiresAt <= now ||
    statement.expiresAt <= now ||
    statement.network !== credential.network ||
    statement.fid !== credential.fid ||
    statement.publicKey !== credential.publicKey ||
    statement.joinId !== credential.joinId ||
    statement.credentialDigest !==
      credential.credentialDigest ||
    statement.issuedAt < credential.issuedAt ||
    statement.expiresAt > credential.expiresAt
  ) {
    throw new Error('Conversation credential mismatch or expiration');
  }

  return statement;
}
