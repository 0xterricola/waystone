import {
  sameBinding,
  type PrivateSessionBinding
} from './privateKeys';

import {
  decodeTavernCredential,
  verifyTavernCredential,
  MAX_CREDENTIAL_BYTES,
  type VerifyOwnership
} from './credential';

import {
  verifyPrivateMessageStatement,
  verifyAuthenticatedPrivateMessage,
  MAX_PRIVATE_STATEMENT_BYTES
} from './privateMessageStatement';

import { MAX_TAVERN_PAYLOAD } from './transport';

export const PRIVATE_MESSAGE_FRAME_DOMAIN =
  'waystone:tavern:private:message-frame';

export const PRIVATE_MESSAGE_FRAME_VERSION = 1;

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
  ) throw new Error('Invalid message frame component');

  const text = decode(bytes);
  const value: unknown = JSON.parse(text);

  if (
    !Array.isArray(value) ||
    JSON.stringify(value) !== text
  ) {
    throw new Error('Noncanonical message frame component');
  }

  return value;
}

export function encodeTavernPrivateMessageFrame(
  credential: Uint8Array,
  statement: Uint8Array
): Uint8Array {
  const payload = encoder.encode(JSON.stringify([
    PRIVATE_MESSAGE_FRAME_DOMAIN,
    PRIVATE_MESSAGE_FRAME_VERSION,
    parsePart(credential, MAX_CREDENTIAL_BYTES),
    parsePart(statement, MAX_PRIVATE_STATEMENT_BYTES)
  ]));

  if (payload.byteLength > MAX_TAVERN_PAYLOAD) {
    throw new Error('Private message frame exceeds limit');
  }

  return payload;
}

export async function verifyTavernPrivateMessageFrame(
  payload: Uint8Array,
  verifyOwnership: VerifyOwnership,
  signal: AbortSignal,
  clock: () => number = Date.now,
  expectedRecipient?: PrivateSessionBinding
) {
  signal.throwIfAborted();

  const value = parsePart(
    payload, MAX_TAVERN_PAYLOAD
  );

  if (
    value.length !== 4 ||
    value[0] !== PRIVATE_MESSAGE_FRAME_DOMAIN ||
    value[1] !== PRIVATE_MESSAGE_FRAME_VERSION ||
    !Array.isArray(value[2]) ||
    !Array.isArray(value[3])
  ) {
    throw new Error('Invalid private message frame');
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

  const statement = await verifyPrivateMessageStatement(
    statementBytes, clock()
  );

  if (
    expectedRecipient &&
    !sameBinding(
      statement.recipient,
      expectedRecipient
    )
  ) {
    throw new Error('Unrelated private recipient');
  }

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
    statement.sender.network !== credential.network ||
    statement.sender.fid !== credential.fid ||
    statement.publicKey !== credential.publicKey ||
    statement.sender.joinId !== credential.joinId ||
    statement.sender.credentialDigest !== digest ||
    statement.issuedAt < credential.issuedAt ||
    statement.expiresAt > credential.expiresAt
  ) {
    throw new Error('Private message frame binding mismatch');
  }

  const verified = await verifyTavernCredential(
    credentialBytes,
    verifyOwnership,
    signal,
    clock
  );

  return verifyAuthenticatedPrivateMessage(
    statementBytes,
    verified,
    signal,
    clock
  );
}
