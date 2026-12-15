const MAX_UINT64 = 18446744073709551615n;
const MAX_UINT32 = 4294967295;

interface KeyMessageInput {
  readonly fid: string;
  readonly publicKey: string;
  readonly timestamp: number;
  readonly deadline: number;
  readonly nonce: number;
}

export interface KeyAddInput extends KeyMessageInput {
  readonly custodySignature: string;
  readonly metadata: string;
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

function uint32(value: number, label: string): bigint {
  if (!Number.isInteger(value) ||
      value <= 0 ||
      value > MAX_UINT32) {
    throw new Error(`Invalid ${label}`);
  }

  return BigInt(value);
}

function parseHex(
  value: string,
  label: string,
  min: number,
  max = min
): Uint8Array {
  if (typeof value !== 'string' ||
      !/^0x(?:[0-9a-fA-F]{2})+$/.test(value)) {
    throw new Error(`Invalid ${label}`);
  }

  const length = (value.length - 2) / 2;

  if (length < min || length > max) {
    throw new Error(`Invalid ${label} length`);
  }

  return Uint8Array.from(
    value.slice(2).match(/../g)!,
    byte => Number.parseInt(byte, 16)
  );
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

function bytes(
  field: number,
  value: Uint8Array
): number[] {
  return [
    ...varint(BigInt(field * 8 + 2)),
    ...varint(BigInt(value.length)),
    ...value
  ];
}

function validate(input: KeyMessageInput) {
  const fid = parseFid(input.fid);
  const key = parseHex(input.publicKey, 'public key', 32);
  const timestamp = uint32(input.timestamp, 'timestamp');
  const deadline = uint32(input.deadline, 'deadline');
  const nonce = uint32(input.nonce, 'nonce');

  if (deadline <= timestamp) {
    throw new Error('Key authorization expired');
  }

  return { fid, key, timestamp, deadline, nonce };
}

function messageData(
  type: 16 | 17,
  fid: bigint,
  timestamp: bigint,
  body: Uint8Array
): Uint8Array {
  return Uint8Array.from([
    ...uint(1, BigInt(type)),
    ...uint(2, fid),
    ...uint(3, timestamp),
    ...uint(4, 1n),
    ...bytes(type === 16 ? 19 : 20, body)
  ]);
}

export function encodeReactionKeyAdd(
  input: KeyAddInput
): Uint8Array {
  const {
    fid, key, timestamp, deadline, nonce
  } = validate(input);

  const signature = parseHex(
    input.custodySignature, 'custody signature', 65
  );

  const metadata = parseHex(
    input.metadata, 'request metadata', 288
  );

  const body = Uint8Array.from([
    ...bytes(1, key),
    ...uint(2, 1n),
    ...bytes(3, signature),
    ...uint(4, deadline),
    ...uint(5, nonce),
    ...bytes(6, metadata),
    ...uint(7, 1n),
    ...bytes(9, Uint8Array.of(1, 2, 3, 4, 5, 6)),
    ...uint(10, 3600n)
  ]);

  return messageData(16, fid, timestamp, body);
}

export function encodeReactionKeySelfRemove(
  input: KeyMessageInput
): Uint8Array {
  const {
    fid, key, timestamp, deadline, nonce
  } = validate(input);

  const body = Uint8Array.from([
    ...bytes(1, key),
    ...uint(3, 2n),
    ...uint(4, deadline),
    ...uint(5, nonce)
  ]);

  return messageData(17, fid, timestamp, body);
}
