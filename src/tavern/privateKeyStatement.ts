import {
  identityId
} from '../auth/identity';

import {
  TAVERN_AUDIENCE,
  TAVERN_CONTENT_TOPIC,
  PRESENCE_CLOCK_SKEW
} from './protocol';

import {
  isVerifiedTavernCredential,
  type VerifiedTavernCredential
} from './credential';

import {
  importEncryptionPublicKey,
  validateEncryptionPublicKey,
  type PrivateSessionBinding
} from './privateKeys';

export const PRIVATE_KEY_DOMAIN =
  'waystone:tavern:private:key-announcement';

export const PRIVATE_KEY_VERSION = 1;
export const PRIVATE_KEY_TTL = 60_000;
export const MAX_PRIVATE_KEY_STATEMENT_BYTES = 2048;

export interface PrivateKeyStatement
  extends PrivateSessionBinding {
  readonly publicKey: string;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

const encoder = new TextEncoder();

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

function unhex(value: string) {
  const result = new Uint8Array(value.length / 2);

  for (let i = 0; i < result.length; i++) {
    result[i] = parseInt(
      value.slice(i * 2, i * 2 + 2),
      16
    );
  }

  return result;
}

function fields(
  statement: PrivateKeyStatement,
  now: number
) {
  if (
    !Number.isSafeInteger(now) ||
    now <= 0 ||
    typeof statement.fid !== 'string'
  ) {
    throw new Error('Invalid key announcement context');
  }

  identityId(statement);

  validateEncryptionPublicKey(
    statement.encryptionPublicKey
  );

  if (
    typeof statement.publicKey !== 'string' ||
    !/^04[0-9a-f]{128}$/.test(statement.publicKey) ||
    statement.publicKey ===
      statement.encryptionPublicKey ||
    typeof statement.joinId !== 'string' ||
    !/^[0-9a-f]{64}$/.test(statement.joinId) ||
    typeof statement.credentialDigest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(statement.credentialDigest) ||
    !Number.isSafeInteger(statement.issuedAt) ||
    !Number.isSafeInteger(statement.expiresAt) ||
    statement.issuedAt <= 0 ||
    statement.issuedAt > now + PRESENCE_CLOCK_SKEW ||
    statement.expiresAt <= now ||
    statement.expiresAt <= statement.issuedAt ||
    statement.expiresAt - statement.issuedAt >
      PRIVATE_KEY_TTL
  ) {
    throw new Error('Invalid key announcement');
  }

  return [
    PRIVATE_KEY_DOMAIN,
    PRIVATE_KEY_VERSION,
    TAVERN_AUDIENCE,
    TAVERN_CONTENT_TOPIC,
    statement.network,
    statement.fid,
    statement.publicKey,
    statement.credentialDigest,
    statement.joinId,
    statement.encryptionPublicKey,
    statement.issuedAt,
    statement.expiresAt
  ] as const;
}

export async function signPrivateKeyStatement(
  statement: PrivateKeyStatement,
  key: CryptoKey,
  now = Date.now()
): Promise<Uint8Array> {
  const canonical = fields(statement, now);

  await importEncryptionPublicKey(
    statement.encryptionPublicKey
  );

  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      key,
      encoder.encode(JSON.stringify(canonical))
    )
  );

  if (signature.byteLength !== 64) {
    throw new Error('Invalid key announcement signature');
  }

  const payload = encoder.encode(
    JSON.stringify([...canonical, hex(signature)])
  );

  if (
    payload.byteLength >
    MAX_PRIVATE_KEY_STATEMENT_BYTES
  ) {
    throw new Error('Key announcement exceeds size limit');
  }

  return payload;
}

export async function verifyPrivateKeyStatement(
  payload: Uint8Array,
  now = Date.now()
): Promise<PrivateKeyStatement> {
  if (
    !(payload instanceof Uint8Array) ||
    payload.byteLength === 0 ||
    payload.byteLength >
      MAX_PRIVATE_KEY_STATEMENT_BYTES
  ) {
    throw new Error('Invalid key announcement size');
  }

  const text = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true
  }).decode(payload);

  const value: unknown = JSON.parse(text);

  if (
    !Array.isArray(value) ||
    value.length !== 13 ||
    value[0] !== PRIVATE_KEY_DOMAIN ||
    value[1] !== PRIVATE_KEY_VERSION ||
    value[2] !== TAVERN_AUDIENCE ||
    value[3] !== TAVERN_CONTENT_TOPIC ||
    typeof value[12] !== 'string' ||
    !/^[0-9a-f]{128}$/.test(value[12])
  ) {
    throw new Error('Invalid key announcement encoding');
  }

  const statement: PrivateKeyStatement = Object.freeze({
    network: value[4],
    fid: value[5],
    publicKey: value[6],
    credentialDigest: value[7],
    joinId: value[8],
    encryptionPublicKey: value[9],
    issuedAt: value[10],
    expiresAt: value[11]
  });

  const canonical = fields(statement, now);

  if (
    JSON.stringify([...canonical, value[12]]) !== text
  ) {
    throw new Error('Noncanonical key announcement');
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
    unhex(value[12]),
    encoder.encode(JSON.stringify(canonical))
  );

  if (!valid) {
    throw new Error('Invalid key announcement signature');
  }

  await importEncryptionPublicKey(
    statement.encryptionPublicKey
  );

  return statement;
}

export interface AuthenticatedPrivateKeyStatement {
  readonly credential: VerifiedTavernCredential;
  readonly statement: PrivateKeyStatement;
}

const authenticated =
  new WeakSet<AuthenticatedPrivateKeyStatement>();

export function isAuthenticatedPrivateKeyStatement(
  value: AuthenticatedPrivateKeyStatement
): boolean {
  return authenticated.has(value);
}

export async function verifyAuthenticatedPrivateKey(
  payload: Uint8Array,
  credential: VerifiedTavernCredential,
  signal: AbortSignal,
  clock: () => number = Date.now
): Promise<AuthenticatedPrivateKeyStatement> {
  signal.throwIfAborted();

  if (!isVerifiedTavernCredential(credential)) {
    throw new Error('Unverified key announcement credential');
  }

  const statement = await verifyPrivateKeyStatement(
    payload,
    clock()
  );

  signal.throwIfAborted();

  const now = clock();

  if (
    !Number.isSafeInteger(now) ||
    now <= 0 ||
    now < credential.issuedAt ||
    credential.expiresAt <= now ||
    statement.expiresAt <= now ||
    statement.issuedAt > now + PRESENCE_CLOCK_SKEW ||
    statement.issuedAt < credential.issuedAt ||
    statement.expiresAt > credential.expiresAt ||
    statement.network !== credential.network ||
    statement.fid !== credential.fid ||
    statement.publicKey !== credential.publicKey ||
    statement.joinId !== credential.joinId ||
    statement.credentialDigest !== credential.credentialDigest
  ) {
    throw new Error('Key announcement binding mismatch');
  }

  const result = Object.freeze({
    credential,
    statement
  });

  authenticated.add(result);

  return result;
}
