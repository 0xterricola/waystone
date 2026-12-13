const MAX_UINT64 = 18446744073709551615n;
const MAX_UINT32 = 4294967295;

export const MAX_REPLY_BYTES = 320;

export interface OriginalCastIntent {
  readonly fid: string;
  readonly text: string;
  readonly timestamp: number;
}

export interface ReplyIntent extends OriginalCastIntent {
  readonly parentFid: string;
  readonly parentHash: string;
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

export function validateReplyText(
  text: string
): Uint8Array {
  if (typeof text !== 'string' ||
      text.trim().length === 0) {
    throw new Error('Reply text is empty');
  }

  // Reject malformed UTF-16 rather than silently replacing
  // unmatched surrogate code units during UTF-8 encoding.
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i);

    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = text.charCodeAt(i + 1);

      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        throw new Error('Invalid reply Unicode');
      }

      i++;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) {
      throw new Error('Invalid reply Unicode');
    }
  }

  const encoded = new TextEncoder().encode(text);

  if (encoded.length > MAX_REPLY_BYTES) {
    throw new Error('Reply exceeds 320 UTF-8 bytes');
  }

  return encoded;
}

function encodeCastAdd(
  intent: OriginalCastIntent,
  parent?: Uint8Array
): Uint8Array {
  const fid = parseFid(intent.fid);
  const text = validateReplyText(intent.text);

  if (!Number.isInteger(intent.timestamp) ||
      intent.timestamp <= 0 ||
      intent.timestamp > MAX_UINT32) {
    throw new Error('Invalid cast timestamp');
  }

  // Standard plain-text CAST_ADD.
  // Parent is present only for replies.
  // CastType and format_version retain protobuf defaults.
  const body = Uint8Array.from([
    ...(parent ? bytes(3, parent) : []),
    ...bytes(4, text)
  ]);

  return Uint8Array.from([
    ...uint(1, 1n),
    ...uint(2, fid),
    ...uint(3, BigInt(intent.timestamp)),
    ...uint(4, 1n),
    ...bytes(5, body)
  ]);
}

export function encodeReplyMessageData(
  intent: ReplyIntent
): Uint8Array {
  const parentFid = parseFid(intent.parentFid);
  const parentHash = parseHash(intent.parentHash);

  const parent = Uint8Array.from([
    ...uint(1, parentFid),
    ...bytes(2, parentHash)
  ]);

  return encodeCastAdd(intent, parent);
}

export function encodeOriginalCastMessageData(
  intent: OriginalCastIntent
): Uint8Array {
  if ('parentFid' in intent ||
      'parentHash' in intent ||
      'parentCastId' in intent ||
      'parentUrl' in intent ||
      'parent' in intent) {
    throw new Error('Original cast cannot contain a parent');
  }

  return encodeCastAdd(intent);
}

export interface CastRemoveIntent {
  readonly fid: string;
  readonly targetFid: string;
  readonly targetHash: string;
  readonly timestamp: number;
}

export function encodeCastRemoveMessageData(
  intent: CastRemoveIntent
): Uint8Array {
  const fid = parseFid(intent.fid);
  const owner = parseFid(intent.targetFid);
  const targetHash = parseHash(intent.targetHash);

  if (fid !== owner) {
    throw new Error('Cannot remove another account’s cast');
  }

  if (!Number.isInteger(intent.timestamp) ||
      intent.timestamp <= 0 ||
      intent.timestamp > MAX_UINT32) {
    throw new Error('Invalid cast removal timestamp');
  }

  // CAST_REMOVE is scoped to the actor's FID.
  // targetFid is a local ownership assertion, not a wire field.
  const body = Uint8Array.from([
    ...bytes(1, targetHash)
  ]);

  return Uint8Array.from([
    ...uint(1, 2n),
    ...uint(2, fid),
    ...uint(3, BigInt(intent.timestamp)),
    ...uint(4, 1n),
    ...bytes(6, body)
  ]);
}
