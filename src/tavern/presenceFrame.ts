import {
  MAX_CREDENTIAL_BYTES,
  decodeTavernCredential,
  verifyTavernCredential,
  verifyAuthenticatedPresence,
  type VerifyOwnership,
  type VerifiedTavernCredential
} from './credential';

import {
  MAX_STATEMENT_BYTES,
  verifyPresenceStatement,
  type PresenceStatement
} from './presenceStatement';

import {
  MAX_TAVERN_PAYLOAD
} from './transport';

export const FRAME_DOMAIN =
  'waystone:tavern:frame';

export const FRAME_VERSION = 1;

const encoder = new TextEncoder();

interface PresenceFrame {
  readonly credentialBytes: Uint8Array;
  readonly statementBytes: Uint8Array;
}

export interface AuthenticatedPresenceFrame {
  readonly credential: VerifiedTavernCredential;
  readonly statement: PresenceStatement;
}

const authenticatedFrames =
  new WeakSet<AuthenticatedPresenceFrame>();

export function isAuthenticatedPresenceFrame(
  value: AuthenticatedPresenceFrame
): boolean {
  return authenticatedFrames.has(value);
}

function parseCanonicalArray(
  bytes: Uint8Array,
  limit: number
): unknown[] {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength === 0 ||
    bytes.byteLength > limit
  ) {
    throw new Error('Invalid Tavern frame size');
  }

  const text = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true
  }).decode(bytes);

  const value: unknown = JSON.parse(text);

  if (
    !Array.isArray(value) ||
    JSON.stringify(value) !== text
  ) {
    throw new Error('Noncanonical Tavern frame');
  }

  return value;
}

export function encodeTavernPresenceFrame(
  credentialBytes: Uint8Array,
  statementBytes: Uint8Array
): Uint8Array {
  const credential = parseCanonicalArray(
    credentialBytes,
    MAX_CREDENTIAL_BYTES
  );

  const statement = parseCanonicalArray(
    statementBytes,
    MAX_STATEMENT_BYTES
  );

  const frame = encoder.encode(JSON.stringify([
    FRAME_DOMAIN,
    FRAME_VERSION,
    credential,
    statement
  ]));

  if (frame.byteLength > MAX_TAVERN_PAYLOAD) {
    throw new Error('Tavern frame exceeds transport limit');
  }

  return frame;
}

export function decodeTavernPresenceFrame(
  payload: Uint8Array
): PresenceFrame {
  const frame = parseCanonicalArray(
    payload,
    MAX_TAVERN_PAYLOAD
  );

  if (
    frame.length !== 4 ||
    frame[0] !== FRAME_DOMAIN ||
    frame[1] !== FRAME_VERSION ||
    !Array.isArray(frame[2]) ||
    !Array.isArray(frame[3])
  ) {
    throw new Error('Invalid Tavern presence envelope');
  }

  const credentialBytes = encoder.encode(
    JSON.stringify(frame[2])
  );

  const statementBytes = encoder.encode(
    JSON.stringify(frame[3])
  );

  if (
    credentialBytes.byteLength > MAX_CREDENTIAL_BYTES ||
    statementBytes.byteLength > MAX_STATEMENT_BYTES
  ) {
    throw new Error('Invalid Tavern frame component size');
  }

  return Object.freeze({
    credentialBytes,
    statementBytes
  });
}

export async function verifyTavernPresenceFrame(
  payload: Uint8Array,
  verifyOwnership: VerifyOwnership,
  signal: AbortSignal,
  clock: () => number = Date.now
): Promise<AuthenticatedPresenceFrame> {
  signal.throwIfAborted();

  const {
    credentialBytes,
    statementBytes
  } = decodeTavernPresenceFrame(payload);

  const candidate = decodeTavernCredential(
    credentialBytes,
    clock()
  );

  // Verify key possession before performing network
  // account-ownership verification.
  const statement = await verifyPresenceStatement(
    statementBytes,
    clock()
  );

  signal.throwIfAborted();

  const digest = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      new Uint8Array(credentialBytes)
    )
  );

  const credentialDigest = Array.from(
    digest,
    byte => byte.toString(16).padStart(2, '0')
  ).join('');

  signal.throwIfAborted();

  const now = clock();

  if (
    !Number.isSafeInteger(now) ||
    now < candidate.issuedAt ||
    candidate.expiresAt <= now ||
    statement.expiresAt <= now ||
    statement.network !== candidate.network ||
    statement.fid !== candidate.fid ||
    statement.publicKey !== candidate.publicKey ||
    statement.joinId !== candidate.joinId ||
    statement.credentialDigest !== credentialDigest ||
    statement.issuedAt < candidate.issuedAt ||
    statement.expiresAt > candidate.expiresAt
  ) {
    throw new Error('Tavern frame credential binding mismatch');
  }

  const credential = await verifyTavernCredential(
    credentialBytes,
    verifyOwnership,
    signal,
    clock
  );

  // The initial signature check is only preflight.
  // Require the authenticated credential boundary
  // before returning an accepted presence statement.
  const authenticated =
    await verifyAuthenticatedPresence(
      statementBytes,
      credential,
      signal,
      clock
    );

  signal.throwIfAborted();

  const verified = Object.freeze({
    credential,
    statement: authenticated
  });

  authenticatedFrames.add(verified);

  return verified;
}
