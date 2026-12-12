import { blake3 } from '@noble/hashes/blake3';
import type { PostingKey } from '../auth/postingKey';

const MAX_DATA_BYTES = 4096;

export interface SignedEnvelope {
  readonly hash: string;
  readonly bytes: Uint8Array;
}

function varint(value: number): number[] {
  const result: number[] = [];

  while (value >= 128) {
    result.push((value % 128) + 128);
    value = Math.floor(value / 128);
  }

  result.push(value);
  return result;
}

function bytesField(
  field: number,
  value: Uint8Array
): number[] {
  return [
    ...varint(field * 8 + 2),
    ...varint(value.byteLength),
    ...value
  ];
}

function publicKeyBytes(value: string): Uint8Array {
  if (!/^0x[0-9a-f]{64}$/.test(value)) {
    throw new Error('Invalid posting public key');
  }

  return Uint8Array.from(
    value.slice(2).match(/../g)!,
    byte => Number.parseInt(byte, 16)
  );
}

export function hashMessageData(
  data: Uint8Array
): Uint8Array {
  if (!(data instanceof Uint8Array) ||
      data.byteLength === 0 ||
      data.byteLength > MAX_DATA_BYTES) {
    throw new Error('Invalid message data length');
  }

  return blake3(data, { dkLen: 20 });
}

export async function signMessageEnvelope(
  data: Uint8Array,
  key: PostingKey
): Promise<SignedEnvelope> {
  if (key.disposed) {
    throw new Error('Posting key disposed');
  }

  if (!(data instanceof Uint8Array) ||
      data.byteLength === 0 ||
      data.byteLength > MAX_DATA_BYTES) {
    throw new Error('Invalid message data length');
  }

  const snapshot = new Uint8Array(data);
  const signer = publicKeyBytes(key.publicKey);
  const hash = hashMessageData(snapshot);

  const returnedSignature = await key.signDigest(
    new Uint8Array(hash)
  );

  if (key.disposed) {
    throw new Error('Posting key disposed');
  }

  if (!(returnedSignature instanceof Uint8Array) ||
      returnedSignature.byteLength !== 64) {
    throw new Error('Invalid envelope signature');
  }

  const signature = new Uint8Array(returnedSignature);

  const publicKey = await crypto.subtle.importKey(
    'raw', new Uint8Array(signer), 'Ed25519', false, ['verify']
  );

  const verified = await crypto.subtle.verify(
    'Ed25519',
    publicKey,
    new Uint8Array(signature),
    new Uint8Array(hash)
  );

  if (!verified) {
    throw new Error('Envelope signature verification failed');
  }

  if (key.disposed) {
    throw new Error('Posting key disposed');
  }

  const bytes = Uint8Array.from([
    ...bytesField(1, snapshot),
    ...bytesField(2, hash),
    24, 1,
    ...bytesField(4, signature),
    40, 1,
    ...bytesField(6, signer),
    ...bytesField(7, snapshot)
  ]);

  return {
    hash: '0x' + Array.from(
      hash, byte => byte.toString(16).padStart(2, '0')
    ).join(''),
    bytes
  };
}
