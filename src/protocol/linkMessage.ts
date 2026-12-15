const MAX_UINT64 = 18446744073709551615n;
const MAX_UINT32 = 4294967295;

export interface FollowIntent {
  readonly fid: string;
  readonly targetFid: string;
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

/**
 * Encodes Hypersnap follow/unfollow MessageData.
 *
 * Fixed network: mainnet.
 * Fixed link type: follow.
 * No displayTimestamp or compaction authority.
 */
export function encodeFollowMessageData(
  intent: FollowIntent
): Uint8Array {
  const fid = parseFid(intent.fid);
  const targetFid = parseFid(intent.targetFid);

  if (intent.operation !== 'add' &&
      intent.operation !== 'remove') {
    throw new Error('Invalid follow operation');
  }

  if (!Number.isInteger(intent.timestamp) ||
      intent.timestamp <= 0 ||
      intent.timestamp > MAX_UINT32) {
    throw new Error('Invalid follow timestamp');
  }

  const body = Uint8Array.from([
    ...bytes(1, new TextEncoder().encode('follow')),
    ...uint(3, targetFid)
  ]);

  return Uint8Array.from([
    ...uint(1, intent.operation === 'add' ? 5n : 6n),
    ...uint(2, fid),
    ...uint(3, BigInt(intent.timestamp)),
    ...uint(4, 1n),
    ...bytes(14, body)
  ]);
}
