import {
  identityId,
  type PlayerIdentity
} from '../auth/identity';

import {
  encodeDestination,
  decodeDestination,
  type WorldDestination
} from './destination';

import {
  WORLD_AUDIENCE,
  WORLD_CONTENT_TOPIC,
  WORLD_LOCATION_DOMAIN,
  WORLD_VERSION,
  WORLD_LOCATION_TTL,
  WORLD_CLOCK_SKEW
} from './protocol';

export const MAX_WORLD_STATEMENT_BYTES = 2048;

export type WorldLocationState =
  | Readonly<{
      kind: 'occupancy';
      destination: WorldDestination;
    }>
  | Readonly<{
      kind: 'leave';
      destination: null;
    }>;

export interface WorldLocationStatement
  extends PlayerIdentity {
  readonly publicKey: string;
  readonly credentialDigest: string;
  readonly joinId: string;
  readonly sequence: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly state: WorldLocationState;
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

function fields(
  statement: WorldLocationStatement,
  now: number
) {
  identityId(statement);

  if (
    typeof statement.publicKey !== 'string' ||
    !/^04[0-9a-f]{128}$/.test(statement.publicKey) ||
    typeof statement.credentialDigest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(statement.credentialDigest) ||
    typeof statement.joinId !== 'string' ||
    !/^[0-9a-f]{64}$/.test(statement.joinId) ||
    !Number.isSafeInteger(statement.sequence) ||
    statement.sequence < 0 ||
    !Number.isSafeInteger(now) ||
    now <= 0 ||
    !Number.isSafeInteger(statement.issuedAt) ||
    !Number.isSafeInteger(statement.expiresAt) ||
    statement.issuedAt <= 0 ||
    statement.issuedAt > now + WORLD_CLOCK_SKEW ||
    statement.expiresAt <= now ||
    statement.expiresAt <= statement.issuedAt ||
    statement.expiresAt - statement.issuedAt >
      WORLD_LOCATION_TTL
  ) {
    throw new Error('Invalid world location statement');
  }

  let destination: string | null;

  if (statement.state.kind === 'occupancy') {
    destination = encodeDestination(
      statement.state.destination
    );
  } else if (
    statement.state.kind === 'leave' &&
    statement.state.destination === null
  ) {
    destination = null;
  } else {
    throw new Error('Invalid world location state');
  }

  return [
    WORLD_LOCATION_DOMAIN,
    WORLD_VERSION,
    WORLD_AUDIENCE,
    WORLD_CONTENT_TOPIC,
    statement.network,
    statement.fid,
    statement.publicKey,
    statement.credentialDigest,
    statement.joinId,
    statement.sequence,
    statement.issuedAt,
    statement.expiresAt,
    statement.state.kind,
    destination
  ] as const;
}

export async function signWorldLocation(
  statement: WorldLocationStatement,
  privateKey: CryptoKey,
  now = Date.now()
): Promise<Uint8Array> {
  if (
    privateKey.type !== 'private' ||
    privateKey.extractable ||
    privateKey.algorithm.name !== 'ECDSA' ||
    !privateKey.usages.includes('sign')
  ) {
    throw new Error('Invalid world signing key');
  }

  // Snapshot canonical fields before asynchronous signing.
  const canonical = fields(statement, now);

  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      privateKey,
      encoder.encode(JSON.stringify(canonical))
    )
  );

  if (signature.byteLength !== 64) {
    throw new Error('Invalid world signature length');
  }

  const payload = encoder.encode(JSON.stringify([
    ...canonical,
    hex(signature)
  ]));

  if (
    payload.byteLength >
    MAX_WORLD_STATEMENT_BYTES
  ) {
    throw new Error('World statement exceeds limit');
  }

  return payload;
}

export async function verifyWorldLocation(
  payload: Uint8Array,
  now = Date.now()
): Promise<WorldLocationStatement> {
  if (
    !(payload instanceof Uint8Array) ||
    payload.byteLength === 0 ||
    payload.byteLength >
      MAX_WORLD_STATEMENT_BYTES
  ) {
    throw new Error('Invalid world statement size');
  }

  const text = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true
  }).decode(payload);

  const value: unknown = JSON.parse(text);

  if (
    !Array.isArray(value) ||
    value.length !== 15 ||
    value[0] !== WORLD_LOCATION_DOMAIN ||
    value[1] !== WORLD_VERSION ||
    value[2] !== WORLD_AUDIENCE ||
    value[3] !== WORLD_CONTENT_TOPIC ||
    typeof value[14] !== 'string' ||
    !/^[0-9a-f]{128}$/.test(value[14])
  ) {
    throw new Error('Invalid world statement encoding');
  }

  const network = value[4];

  if (
    network !== 'farcaster' &&
    network !== 'hypersnap'
  ) {
    throw new Error('Invalid world identity network');
  }

  let state: WorldLocationState;

  if (value[12] === 'occupancy') {
    state = Object.freeze({
      kind: 'occupancy',
      destination: decodeDestination(value[13])
    });
  } else if (
    value[12] === 'leave' &&
    value[13] === null
  ) {
    state = Object.freeze({
      kind: 'leave',
      destination: null
    });
  } else {
    throw new Error('Invalid world location state');
  }

  const statement: WorldLocationStatement =
    Object.freeze({
      network,
      fid: value[5],
      publicKey: value[6],
      credentialDigest: value[7],
      joinId: value[8],
      sequence: value[9],
      issuedAt: value[10],
      expiresAt: value[11],
      state
    });

  const canonical = fields(statement, now);

  if (
    JSON.stringify([
      ...canonical,
      value[14]
    ]) !== text
  ) {
    throw new Error('Noncanonical world statement');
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
    unhex(value[14]),
    encoder.encode(JSON.stringify(canonical))
  );

  if (!valid) {
    throw new Error('Invalid world location signature');
  }

  return statement;
}
