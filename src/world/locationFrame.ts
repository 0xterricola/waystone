import {
  decodeWorldCredential,
  verifyWorldCredential,
  isVerifiedWorldCredential,
  type VerifiedWorldCredential,
  type VerifyWorldOwnership,
  type WorldCredential
} from './credential';

import {
  verifyWorldLocation,
  MAX_WORLD_STATEMENT_BYTES,
  type WorldLocationStatement
} from './locationStatement';

import {
  WORLD_VERSION,
  WORLD_CLOCK_SKEW,
  MAX_WORLD_PAYLOAD
} from './protocol';

export const WORLD_FRAME_DOMAIN =
  'waystone:world:location-frame';

const encoder = new TextEncoder();

const decoder = new TextDecoder('utf-8', {
  fatal: true,
  ignoreBOM: true
});

export interface AuthenticatedWorldLocation {
  readonly credential: VerifiedWorldCredential;
  readonly statement: WorldLocationStatement;
}

const authenticatedFrames =
  new WeakSet<AuthenticatedWorldLocation>();

export function isAuthenticatedWorldLocation(
  value: unknown
): value is AuthenticatedWorldLocation {
  return (
    typeof value === 'object' &&
    value !== null &&
    authenticatedFrames.has(
      value as AuthenticatedWorldLocation
    )
  );
}

function requirePayload(
  bytes: Uint8Array
): void {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength === 0 ||
    bytes.byteLength > MAX_WORLD_PAYLOAD
  ) {
    throw new Error('Invalid World frame size');
  }
}

async function digest(
  bytes: Uint8Array
): Promise<string> {
  const value = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      new Uint8Array(bytes)
    )
  );

  return Array.from(
    value,
    byte => byte.toString(16).padStart(2, '0')
  ).join('');
}

function requireBinding(
  credential: WorldCredential | VerifiedWorldCredential,
  statement: WorldLocationStatement,
  credentialDigest: string,
  now: number
): void {
  if (
    !Number.isSafeInteger(now) ||
    now < credential.issuedAt ||
    now >= credential.expiresAt ||
    now >= statement.expiresAt ||
    statement.issuedAt > now + WORLD_CLOCK_SKEW ||
    statement.network !== credential.network ||
    statement.fid !== credential.fid ||
    statement.publicKey !== credential.publicKey ||
    statement.joinId !== credential.joinId ||
    statement.credentialDigest !== credentialDigest ||
    statement.issuedAt < credential.issuedAt ||
    statement.expiresAt > credential.expiresAt
  ) {
    throw new Error('World frame credential binding mismatch');
  }
}

export function encodeWorldLocationFrame(
  credentialBytes: Uint8Array,
  statementBytes: Uint8Array,
  now = Date.now()
): Uint8Array {
  decodeWorldCredential(
    credentialBytes,
    now
  );

  if (
    !(statementBytes instanceof Uint8Array) ||
    statementBytes.byteLength === 0 ||
    statementBytes.byteLength >
      MAX_WORLD_STATEMENT_BYTES
  ) {
    throw new Error('Invalid World statement size');
  }

  const credential = JSON.parse(
    decoder.decode(credentialBytes)
  );

  const statement = JSON.parse(
    decoder.decode(statementBytes)
  );

  if (!Array.isArray(statement)) {
    throw new Error('Invalid World statement structure');
  }

  const bytes = encoder.encode(JSON.stringify([
    WORLD_FRAME_DOMAIN,
    WORLD_VERSION,
    credential,
    statement
  ]));

  requirePayload(bytes);

  return bytes;
}

export async function verifyWorldLocationFrame(
  payload: Uint8Array,
  verifyOwnership: VerifyWorldOwnership,
  signal: AbortSignal,
  clock: () => number = Date.now
): Promise<AuthenticatedWorldLocation> {
  signal.throwIfAborted();

  requirePayload(payload);

  const text = decoder.decode(
    new Uint8Array(payload)
  );

  const frame: unknown = JSON.parse(text);

  if (
    !Array.isArray(frame) ||
    frame.length !== 4 ||
    frame[0] !== WORLD_FRAME_DOMAIN ||
    frame[1] !== WORLD_VERSION ||
    !Array.isArray(frame[2]) ||
    !Array.isArray(frame[3]) ||
    JSON.stringify(frame) !== text
  ) {
    throw new Error('Invalid World frame encoding');
  }

  const credentialBytes = encoder.encode(
    JSON.stringify(frame[2])
  );

  const statementBytes = encoder.encode(
    JSON.stringify(frame[3])
  );

  const credential = decodeWorldCredential(
    credentialBytes,
    clock()
  );

  // Reject invalid signatures before remote ownership lookup.
  const statement = await verifyWorldLocation(
    statementBytes,
    clock()
  );

  signal.throwIfAborted();

  const credentialDigest =
    await digest(credentialBytes);

  signal.throwIfAborted();

  requireBinding(
    credential,
    statement,
    credentialDigest,
    clock()
  );

  const verified = await verifyWorldCredential(
    credentialBytes,
    verifyOwnership,
    signal,
    clock
  );

  signal.throwIfAborted();

  if (!isVerifiedWorldCredential(verified)) {
    throw new Error('Unverified World credential');
  }

  requireBinding(
    verified,
    statement,
    verified.credentialDigest,
    clock()
  );

  const authenticated = Object.freeze({
    credential: verified,
    statement
  });

  authenticatedFrames.add(authenticated);

  return authenticated;
}
