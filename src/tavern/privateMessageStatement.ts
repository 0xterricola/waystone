import {
  isVerifiedTavernCredential,
  type VerifiedTavernCredential
} from './credential';

import {
  privateMessageAssociatedData,
  validatePrivateCiphertext,
  type EncryptedPrivateMessage
} from './privateCipher';

import type {
  PrivateSessionBinding
} from './privateKeys';

import {
  TAVERN_AUDIENCE,
  TAVERN_CONTENT_TOPIC
} from './protocol';

export const PRIVATE_STATEMENT_DOMAIN =
  'waystone:tavern:private:signed-message';

export const PRIVATE_STATEMENT_VERSION = 1;
export const MAX_PRIVATE_STATEMENT_BYTES = 4096;

export interface PrivateMessageStatement
  extends EncryptedPrivateMessage {
  readonly publicKey: string;
}

const encoder = new TextEncoder();

function hex(bytes: Uint8Array): string {
  return Array.from(
    bytes,
    byte => byte.toString(16).padStart(2, '0')
  ).join('');
}

function unhex(value: string) {
  const bytes = new Uint8Array(value.length / 2);

  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(
      value.slice(i * 2, i * 2 + 2),
      16
    );
  }

  return bytes;
}

function bindingFields(
  binding: PrivateSessionBinding
) {
  return [
    binding.network,
    binding.fid,
    binding.joinId,
    binding.credentialDigest,
    binding.encryptionPublicKey
  ] as const;
}

function decodeBinding(
  value: unknown
): PrivateSessionBinding {
  if (
    !Array.isArray(value) ||
    value.length !== 5 ||
    !value.every(v => typeof v === 'string')
  ) {
    throw new Error('Invalid private message binding');
  }

  const network = value[0];

  if (
    network !== 'farcaster' &&
    network !== 'hypersnap'
  ) {
    throw new Error('Invalid private message network');
  }

  return Object.freeze({
    network,
    fid: value[1],
    joinId: value[2],
    credentialDigest: value[3],
    encryptionPublicKey: value[4]
  });
}

function fields(
  statement: PrivateMessageStatement,
  now: number
) {
  privateMessageAssociatedData(statement, now);

  validatePrivateCiphertext(statement.ciphertext);

  if (
    typeof statement.publicKey !== 'string' ||
    !/^04[0-9a-f]{128}$/.test(statement.publicKey) ||
    statement.publicKey ===
      statement.sender.encryptionPublicKey
  ) {
    throw new Error('Invalid private signing key');
  }

  return [
    PRIVATE_STATEMENT_DOMAIN,
    PRIVATE_STATEMENT_VERSION,
    TAVERN_AUDIENCE,
    TAVERN_CONTENT_TOPIC,
    bindingFields(statement.sender),
    bindingFields(statement.recipient),
    statement.publicKey,
    statement.sequence,
    statement.issuedAt,
    statement.expiresAt,
    statement.ciphertext
  ] as const;
}

export async function signPrivateMessageStatement(
  statement: PrivateMessageStatement,
  key: CryptoKey,
  now = Date.now()
): Promise<Uint8Array> {
  const canonical = fields(statement, now);

  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      encoder.encode(JSON.stringify(canonical))
    )
  );

  if (signature.byteLength !== 64) {
    throw new Error('Invalid private signature length');
  }

  const payload = encoder.encode(
    JSON.stringify([...canonical, hex(signature)])
  );

  if (
    payload.byteLength >
    MAX_PRIVATE_STATEMENT_BYTES
  ) {
    throw new Error('Private statement exceeds size limit');
  }

  return payload;
}

export async function verifyPrivateMessageStatement(
  payload: Uint8Array,
  now = Date.now()
): Promise<PrivateMessageStatement> {
  if (
    !(payload instanceof Uint8Array) ||
    payload.byteLength === 0 ||
    payload.byteLength >
      MAX_PRIVATE_STATEMENT_BYTES
  ) {
    throw new Error('Invalid private statement size');
  }

  const text = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true
  }).decode(payload);

  const value: unknown = JSON.parse(text);

  if (
    !Array.isArray(value) ||
    value.length !== 12 ||
    value[0] !== PRIVATE_STATEMENT_DOMAIN ||
    value[1] !== PRIVATE_STATEMENT_VERSION ||
    value[2] !== TAVERN_AUDIENCE ||
    value[3] !== TAVERN_CONTENT_TOPIC ||
    typeof value[11] !== 'string' ||
    !/^[0-9a-f]{128}$/.test(value[11])
  ) {
    throw new Error('Invalid private statement encoding');
  }

  const statement: PrivateMessageStatement =
    Object.freeze({
      sender: decodeBinding(value[4]),
      recipient: decodeBinding(value[5]),
      publicKey: value[6],
      sequence: value[7],
      issuedAt: value[8],
      expiresAt: value[9],
      ciphertext: value[10]
    });

  const canonical = fields(statement, now);

  if (
    JSON.stringify([...canonical, value[11]]) !== text
  ) {
    throw new Error('Noncanonical private statement');
  }

  const key = await crypto.subtle.importKey(
    'raw',
    unhex(statement.publicKey),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify']
  );

  const valid = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    unhex(value[11]),
    encoder.encode(JSON.stringify(canonical))
  );

  if (!valid) {
    throw new Error('Invalid private message signature');
  }

  return statement;
}

export interface AuthenticatedPrivateMessage {
  readonly credential: VerifiedTavernCredential;
  readonly statement: PrivateMessageStatement;
}

const authenticated =
  new WeakSet<AuthenticatedPrivateMessage>();

export function isAuthenticatedPrivateMessage(
  value: AuthenticatedPrivateMessage
): boolean {
  return authenticated.has(value);
}

export async function verifyAuthenticatedPrivateMessage(
  payload: Uint8Array,
  credential: VerifiedTavernCredential,
  signal: AbortSignal,
  clock: () => number = Date.now
): Promise<AuthenticatedPrivateMessage> {
  signal.throwIfAborted();

  if (!isVerifiedTavernCredential(credential)) {
    throw new Error('Unverified private message credential');
  }

  const statement =
    await verifyPrivateMessageStatement(
      payload,
      clock()
    );

  signal.throwIfAborted();

  const now = clock();

  privateMessageAssociatedData(statement, now);

  if (
    now < credential.issuedAt ||
    credential.expiresAt <= now ||
    statement.issuedAt < credential.issuedAt ||
    statement.expiresAt > credential.expiresAt ||
    statement.sender.network !== credential.network ||
    statement.sender.fid !== credential.fid ||
    statement.sender.joinId !== credential.joinId ||
    statement.sender.credentialDigest !==
      credential.credentialDigest ||
    statement.publicKey !== credential.publicKey
  ) {
    throw new Error('Private message credential mismatch');
  }

  const result = Object.freeze({
    credential,
    statement
  });

  authenticated.add(result);

  return result;
}
