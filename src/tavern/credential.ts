import {
  verifyConversationStatement,
  type ConversationStatement
} from './conversationStatement';

import {
  identityId,
  type IdentityNetwork
} from '../auth/identity';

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
export const MAX_CREDENTIAL_AGE = 30 * 60_000;
export const MAX_CREDENTIAL_BYTES = 12 * 1024;

export interface TavernCredential {
  readonly network: IdentityNetwork;
  readonly fid: string;
  readonly publicKey: string;
  readonly joinId: string;
  readonly issuedAt: number;
  readonly expiresAt: number;

  // Hypersnap: wallet address.
  // Farcaster: signed SIWF message.
  readonly proof: string;
  readonly signature: string;
}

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

const encoder = new TextEncoder();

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
  if (
    !Number.isSafeInteger(now) ||
    now <= 0 ||
    typeof credential.fid !== 'string'
  ) {
    throw new Error('Invalid credential identity or clock');
  }

  identityId({
    network: credential.network,
    fid: credential.fid
  });

  if (
    typeof credential.publicKey !== 'string' ||
    !/^04[0-9a-f]{128}$/.test(credential.publicKey) ||
    typeof credential.joinId !== 'string' ||
    !/^[0-9a-f]{64}$/.test(credential.joinId) ||
    !Number.isSafeInteger(credential.issuedAt) ||
    !Number.isSafeInteger(credential.expiresAt) ||
    credential.issuedAt <= 0 ||
    credential.issuedAt > now ||
    credential.expiresAt <= now ||
    credential.expiresAt <= credential.issuedAt ||
    credential.expiresAt - credential.issuedAt >
      MAX_CREDENTIAL_AGE ||
    typeof credential.proof !== 'string' ||
    typeof credential.signature !== 'string'
  ) {
    throw new Error('Invalid Tavern credential');
  }

  if (credential.network === 'hypersnap') {
    if (
      !/^0x[0-9a-f]{40}$/.test(credential.proof) ||
      /^0x0{40}$/.test(credential.proof) ||
      !/^0x[0-9a-f]{130}$/.test(credential.signature)
    ) {
      throw new Error('Invalid Hypersnap credential proof');
    }
  } else {
    if (
      credential.proof.length === 0 ||
      credential.proof.length > 8192 ||
      !/^0x(?:[0-9a-f]{2}){1,2048}$/.test(
        credential.signature
      )
    ) {
      throw new Error('Invalid Farcaster credential proof');
    }
  }

  return [
    CREDENTIAL_DOMAIN,
    CREDENTIAL_VERSION,
    TAVERN_AUDIENCE,
    TAVERN_CONTENT_TOPIC,
    credential.network,
    credential.fid,
    credential.publicKey,
    credential.joinId,
    credential.issuedAt,
    credential.expiresAt,
    credential.proof,
    credential.signature
  ] as const;
}

export function encodeTavernCredential(
  credential: TavernCredential,
  now = Date.now()
): Uint8Array {
  const bytes = encoder.encode(
    JSON.stringify(canonicalFields(credential, now))
  );

  if (bytes.byteLength > MAX_CREDENTIAL_BYTES) {
    throw new Error('Tavern credential exceeds size limit');
  }

  return bytes;
}

export function decodeTavernCredential(
  payload: Uint8Array,
  now = Date.now()
): TavernCredential {
  if (
    !(payload instanceof Uint8Array) ||
    payload.byteLength === 0 ||
    payload.byteLength > MAX_CREDENTIAL_BYTES
  ) {
    throw new Error('Invalid Tavern credential size');
  }

  const text = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true
  }).decode(payload);

  const frame: unknown = JSON.parse(text);

  if (
    !Array.isArray(frame) ||
    frame.length !== 12 ||
    frame[0] !== CREDENTIAL_DOMAIN ||
    frame[1] !== CREDENTIAL_VERSION ||
    frame[2] !== TAVERN_AUDIENCE ||
    frame[3] !== TAVERN_CONTENT_TOPIC
  ) {
    throw new Error('Invalid Tavern credential frame');
  }

  const credential: TavernCredential = Object.freeze({
    network: frame[4],
    fid: frame[5],
    publicKey: frame[6],
    joinId: frame[7],
    issuedAt: frame[8],
    expiresAt: frame[9],
    proof: frame[10],
    signature: frame[11]
  });

  if (
    JSON.stringify(
      canonicalFields(credential, now)
    ) !== text
  ) {
    throw new Error('Noncanonical credential encoding');
  }

  return credential;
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
