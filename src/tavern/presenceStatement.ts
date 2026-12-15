import {
  identityId,
  type IdentityNetwork
} from '../auth/identity';

import {
  TAVERN_CONTENT_TOPIC,
  TAVERN_AUDIENCE,
  PRESENCE_DOMAIN,
  PRESENCE_VERSION,
  PRESENCE_TTL,
  PRESENCE_CLOCK_SKEW
} from './protocol';

export type PresenceKind =
  'join' | 'heartbeat' | 'leave';

export interface PresenceStatement {
  readonly network: IdentityNetwork;
  readonly fid: string;
  readonly publicKey: string;
  readonly credentialDigest: string;
  readonly joinId: string;
  readonly sequence: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly kind: PresenceKind;
}

export const MAX_STATEMENT_BYTES = 2048;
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
      value.slice(i * 2, i * 2 + 2), 16
    );
  }

  return bytes;
}

function canonicalFields(
  statement: PresenceStatement,
  now: number
) {
  if (
    !Number.isSafeInteger(now) ||
    now <= 0 ||
    typeof statement.fid !== 'string'
  ) {
    throw new Error('Invalid presence identity or clock');
  }

  identityId({
    network: statement.network,
    fid: statement.fid
  });

  if (
    typeof statement.publicKey !== 'string' ||
    !/^04[0-9a-f]{128}$/.test(statement.publicKey) ||
    typeof statement.credentialDigest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(statement.credentialDigest) ||
    typeof statement.joinId !== 'string' ||
    !/^[0-9a-f]{64}$/.test(statement.joinId) ||
    !Number.isSafeInteger(statement.sequence) ||
    statement.sequence < 0 ||
    !Number.isSafeInteger(statement.issuedAt) ||
    !Number.isSafeInteger(statement.expiresAt) ||
    statement.issuedAt <= 0 ||
    statement.issuedAt > now + PRESENCE_CLOCK_SKEW ||
    statement.expiresAt <= now ||
    statement.expiresAt <= statement.issuedAt ||
    statement.expiresAt - statement.issuedAt > PRESENCE_TTL ||
    (
      statement.kind !== 'join' &&
      statement.kind !== 'heartbeat' &&
      statement.kind !== 'leave'
    ) ||
    (statement.kind === 'join' && statement.sequence !== 0) ||
    (statement.kind !== 'join' && statement.sequence === 0)
  ) {
    throw new Error('Invalid presence statement');
  }

  return [
    PRESENCE_DOMAIN,
    PRESENCE_VERSION,
    TAVERN_AUDIENCE,
    TAVERN_CONTENT_TOPIC,
    statement.network,
    statement.fid,
    statement.publicKey,
    statement.credentialDigest,
    statement.joinId,
    statement.sequence,
    statement.issuedAt,
    statement.expiresAt,
    statement.kind
  ] as const;
}

export function createPresenceJoinId(): string {
  return hex(
    crypto.getRandomValues(new Uint8Array(32))
  );
}

export async function signPresenceStatement(
  statement: PresenceStatement,
  privateKey: CryptoKey,
  now = Date.now()
): Promise<Uint8Array> {
  // Snapshot all fields before asynchronous signing.
  const fields = canonicalFields(statement, now);

  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      privateKey,
      encoder.encode(JSON.stringify(fields))
    )
  );

  if (signature.byteLength !== 64) {
    throw new Error('Invalid presence signature length');
  }

  return encoder.encode(
    JSON.stringify([...fields, hex(signature)])
  );
}

/**
 * Verifies key possession and statement integrity.
 * Does not establish ownership of the claimed FID.
 */
export async function verifyPresenceStatement(
  payload: Uint8Array,
  now = Date.now()
): Promise<PresenceStatement> {
  if (
    !(payload instanceof Uint8Array) ||
    payload.byteLength === 0 ||
    payload.byteLength > MAX_STATEMENT_BYTES
  ) {
    throw new Error('Invalid presence payload size');
  }

  const text = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true
  }).decode(payload);

  const frame: unknown = JSON.parse(text);

  if (
    !Array.isArray(frame) ||
    frame.length !== 14 ||
    frame[0] !== PRESENCE_DOMAIN ||
    frame[1] !== PRESENCE_VERSION ||
    frame[2] !== TAVERN_AUDIENCE ||
    frame[3] !== TAVERN_CONTENT_TOPIC ||
    typeof frame[13] !== 'string' ||
    !/^[0-9a-f]{128}$/.test(frame[13])
  ) {
    throw new Error('Invalid presence frame');
  }

  const statement: PresenceStatement = Object.freeze({
    network: frame[4],
    fid: frame[5],
    publicKey: frame[6],
    credentialDigest: frame[7],
    joinId: frame[8],
    sequence: frame[9],
    issuedAt: frame[10],
    expiresAt: frame[11],
    kind: frame[12]
  });

  const fields = canonicalFields(statement, now);
  const signature = frame[13];

  if (JSON.stringify([...fields, signature]) !== text) {
    throw new Error('Noncanonical presence encoding');
  }

  const publicKey = await crypto.subtle.importKey(
    'raw',
    unhex(statement.publicKey),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['verify']
  );

  const valid = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    publicKey,
    unhex(signature),
    encoder.encode(JSON.stringify(fields))
  );

  if (!valid) {
    throw new Error('Invalid presence signature');
  }

  return statement;
}
