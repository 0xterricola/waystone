const MAX_UINT64 = 18446744073709551615n;
const MAX_UINT32 = 4294967295;
const FARCASTER_EPOCH = 1609459200;

export type ReactionKind = 'like' | 'recast';

export function requireReactionKind(
  kind: ReactionKind
): ReactionKind {
  if (kind !== 'like' && kind !== 'recast') {
    throw new Error('Invalid reaction kind');
  }

  return kind;
}

export interface ReactionIntent {
  readonly fid: string;
  readonly targetFid: string;
  readonly targetHash: string;
  readonly operation: 'add' | 'remove';
  readonly timestamp: number;
}

function parseFid(value: string): bigint {
  if (typeof value !== 'string' ||
      !/^[1-9][0-9]{0,19}$/.test(value)) {
    throw new Error('Invalid FID');
  }

  const fid = BigInt(value);

  if (fid > MAX_UINT64) {
    throw new Error('FID exceeds uint64');
  }

  return fid;
}

function parseHash(value: string): Uint8Array {
  if (typeof value !== 'string' ||
      !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new Error('Invalid cast hash');
  }

  const bytes = new Uint8Array(20);

  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = Number.parseInt(
      value.slice(2 + i * 2, 4 + i * 2), 16
    );
  }

  return bytes;
}

function varint(value: bigint): number[] {
  if (value < 0n || value > MAX_UINT64) {
    throw new Error('Invalid unsigned integer');
  }

  const result: number[] = [];

  while (value >= 128n) {
    result.push(Number(value & 127n) | 128);
    value >>= 7n;
  }

  result.push(Number(value));
  return result;
}

function uint(field: number, value: bigint): number[] {
  return [
    ...varint(BigInt(field * 8)),
    ...varint(value)
  ];
}

function bytes(field: number, value: Uint8Array): number[] {
  return [
    ...varint(BigInt(field * 8 + 2)),
    ...varint(BigInt(value.length)),
    ...value
  ];
}

export function farcasterTimestamp(
  now = Date.now()
): number {
  const timestamp =
    Math.floor(now / 1000) - FARCASTER_EPOCH;

  if (!Number.isInteger(timestamp) ||
      timestamp <= 0 ||
      timestamp > MAX_UINT32) {
    throw new Error('Invalid Farcaster timestamp');
  }

  return timestamp;
}

export function encodeReactionMessageData(
  intent: ReactionIntent,
  kind: ReactionKind
): Uint8Array {
  requireReactionKind(kind);

  const fid = parseFid(intent.fid);
  const targetFid = parseFid(intent.targetFid);
  const hash = parseHash(intent.targetHash);

  if (intent.operation !== 'add' &&
      intent.operation !== 'remove') {
    throw new Error('Invalid reaction operation');
  }

  if (!Number.isInteger(intent.timestamp) ||
      intent.timestamp <= 0 ||
      intent.timestamp > MAX_UINT32) {
    throw new Error('Invalid reaction timestamp');
  }

  const target = Uint8Array.from([
    ...uint(1, targetFid),
    ...bytes(2, hash)
  ]);

  const reaction = Uint8Array.from([
    ...uint(1, kind === 'like' ? 1n : 2n),
    ...bytes(2, target)
  ]);

  return Uint8Array.from([
    ...uint(1, intent.operation === 'add' ? 3n : 4n),
    ...uint(2, fid),
    ...uint(3, BigInt(intent.timestamp)),
    ...uint(4, 1n),
    ...bytes(7, reaction)
  ]);
}


export function encodeLikeMessageData(
  intent: ReactionIntent
): Uint8Array {
  return encodeReactionMessageData(intent, 'like');
}
