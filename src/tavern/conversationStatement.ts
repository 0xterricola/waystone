import {
  identityId,
  type IdentityNetwork
} from '../auth/identity';

import {
  TAVERN_CONTENT_TOPIC,
  TAVERN_AUDIENCE,
  CONVERSATION_DOMAIN,
  CONVERSATION_VERSION,
  CONVERSATION_TTL,
  MAX_CONVERSATION_TEXT_BYTES,
  PRESENCE_CLOCK_SKEW
} from './protocol';

export const MAX_CONVERSATION_STATEMENT_BYTES = 4096;

export interface ConversationStatement {
  readonly network: IdentityNetwork;
  readonly fid: string;
  readonly publicKey: string;
  readonly credentialDigest: string;
  readonly joinId: string;
  readonly sequence: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly text: string;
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
      value.slice(i * 2, i * 2 + 2), 16
    );
  }

  return bytes;
}

export function validateConversationText(
  text: unknown
): asserts text is string {
  if (
    typeof text !== 'string' ||
    text.trim().length === 0 ||
    text.length > MAX_CONVERSATION_TEXT_BYTES ||
    encoder.encode(text).byteLength >
      MAX_CONVERSATION_TEXT_BYTES ||
    /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(text) ||
    /[\ud800-\udfff]/u.test(text)
  ) {
    throw new Error('Invalid conversation text');
  }
}

function canonicalFields(
  statement: ConversationStatement,
  now: number
) {
  if (
    !Number.isSafeInteger(now) ||
    now <= 0 ||
    typeof statement.fid !== 'string'
  ) {
    throw new Error('Invalid conversation identity or clock');
  }

  identityId({
    network: statement.network,
    fid: statement.fid
  });

  validateConversationText(statement.text);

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
    statement.expiresAt - statement.issuedAt >
      CONVERSATION_TTL
  ) {
    throw new Error('Invalid conversation statement');
  }

  return [
    CONVERSATION_DOMAIN,
    CONVERSATION_VERSION,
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
    statement.text
  ] as const;
}

export async function signConversationStatement(
  statement: ConversationStatement,
  privateKey: CryptoKey,
  now = Date.now()
): Promise<Uint8Array> {
  const fields = canonicalFields(statement, now);

  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      privateKey,
      encoder.encode(JSON.stringify(fields))
    )
  );

  if (signature.byteLength !== 64) {
    throw new Error('Invalid conversation signature length');
  }

  const payload = encoder.encode(
    JSON.stringify([...fields, hex(signature)])
  );

  if (
    payload.byteLength >
    MAX_CONVERSATION_STATEMENT_BYTES
  ) {
    throw new Error('Conversation statement exceeds size limit');
  }

  return payload;
}

/**
 * Verifies statement integrity and session key possession.
 * Does not independently authenticate account ownership.
 */
export async function verifyConversationStatement(
  payload: Uint8Array,
  now = Date.now()
): Promise<ConversationStatement> {
  if (
    !(payload instanceof Uint8Array) ||
    payload.byteLength === 0 ||
    payload.byteLength >
      MAX_CONVERSATION_STATEMENT_BYTES
  ) {
    throw new Error('Invalid conversation payload size');
  }

  const text = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true
  }).decode(payload);

  const frame: unknown = JSON.parse(text);

  if (
    !Array.isArray(frame) ||
    frame.length !== 14 ||
    frame[0] !== CONVERSATION_DOMAIN ||
    frame[1] !== CONVERSATION_VERSION ||
    frame[2] !== TAVERN_AUDIENCE ||
    frame[3] !== TAVERN_CONTENT_TOPIC ||
    typeof frame[13] !== 'string' ||
    !/^[0-9a-f]{128}$/.test(frame[13])
  ) {
    throw new Error('Invalid conversation frame');
  }

  const statement: ConversationStatement = Object.freeze({
    network: frame[4],
    fid: frame[5],
    publicKey: frame[6],
    credentialDigest: frame[7],
    joinId: frame[8],
    sequence: frame[9],
    issuedAt: frame[10],
    expiresAt: frame[11],
    text: frame[12]
  });

  const fields = canonicalFields(statement, now);
  const signature = frame[13];

  if (JSON.stringify([...fields, signature]) !== text) {
    throw new Error('Noncanonical conversation encoding');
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
    throw new Error('Invalid conversation signature');
  }

  return statement;
}
