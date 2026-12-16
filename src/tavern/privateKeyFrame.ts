import {
  decodeTavernCredential,
  verifyTavernCredential,
  MAX_CREDENTIAL_BYTES,
  type VerifyOwnership
} from './credential';

import {
  verifyPrivateKeyStatement,
  verifyAuthenticatedPrivateKey,
  MAX_PRIVATE_KEY_STATEMENT_BYTES
} from './privateKeyStatement';

import { MAX_TAVERN_PAYLOAD } from './transport';

export const PRIVATE_KEY_FRAME_DOMAIN =
  'waystone:tavern:private:key-frame';

export const PRIVATE_KEY_FRAME_VERSION = 1;

const encoder = new TextEncoder();

function decode(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true
  }).decode(bytes);
}

function parsePart(
  bytes: Uint8Array,
  maximum: number
): unknown[] {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.byteLength === 0 ||
    bytes.byteLength > maximum
  ) throw new Error('Invalid key frame component');

  const text = decode(bytes);
  const value: unknown = JSON.parse(text);

  if (
    !Array.isArray(value) ||
    JSON.stringify(value) !== text
  ) {
    throw new Error('Noncanonical key frame component');
  }

  return value;
}

export function encodeTavernPrivateKeyFrame(
  credential: Uint8Array,
  statement: Uint8Array
): Uint8Array {
  const payload = encoder.encode(JSON.stringify([
    PRIVATE_KEY_FRAME_DOMAIN,
    PRIVATE_KEY_FRAME_VERSION,
    parsePart(credential, MAX_CREDENTIAL_BYTES),
    parsePart(statement, MAX_PRIVATE_KEY_STATEMENT_BYTES)
  ]));

  if (payload.byteLength > MAX_TAVERN_PAYLOAD) {
    throw new Error('Private key frame exceeds limit');
  }

  return payload;
}

export async function verifyTavernPrivateKeyFrame(
  payload: Uint8Array,
  verifyOwnership: VerifyOwnership,
  signal: AbortSignal,
  clock: () => number = Date.now
) {
  signal.throwIfAborted();

  const value = parsePart(
    payload, MAX_TAVERN_PAYLOAD
  );

  if (
    value.length !== 4 ||
    value[0] !== PRIVATE_KEY_FRAME_DOMAIN ||
    value[1] !== PRIVATE_KEY_FRAME_VERSION ||
    !Array.isArray(value[2]) ||
    !Array.isArray(value[3])
  ) {
    throw new Error('Invalid private key frame');
  }

  const credentialBytes = encoder.encode(
    JSON.stringify(value[2])
  );

  const statementBytes = encoder.encode(
    JSON.stringify(value[3])
  );

  const credential = decodeTavernCredential(
    credentialBytes, clock()
  );

  const statement = await verifyPrivateKeyStatement(
    statementBytes, clock()
  );

  const digest = Array.from(
    new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256', credentialBytes
      )
    ),
    byte => byte.toString(16).padStart(2, '0')
  ).join('');

  signal.throwIfAborted();

  // Reject invalid bindings before external
  // account ownership verification.
  if (
    statement.network !== credential.network ||
    statement.fid !== credential.fid ||
    statement.publicKey !== credential.publicKey ||
    statement.joinId !== credential.joinId ||
    statement.credentialDigest !== digest ||
    statement.issuedAt < credential.issuedAt ||
    statement.expiresAt > credential.expiresAt
  ) {
    throw new Error('Private key frame binding mismatch');
  }

  const verified = await verifyTavernCredential(
    credentialBytes,
    verifyOwnership,
    signal,
    clock
  );

  return verifyAuthenticatedPrivateKey(
    statementBytes,
    verified,
    signal,
    clock
  );
}
