import {
  encodeAbiParameters,
  recoverTypedDataAddress,
  type Hex,
  type Address
} from 'viem';

export const REACTION_KEY_TTL = 3600;
export const REACTION_SCOPES = Object.freeze([1, 2, 3, 4, 5, 6] as const);

const MAX_UINT32 = 4294967295;
const MAX_UINT64 = 18446744073709551615n;

const domain = {
  name: 'Farcaster KeyAdd',
  version: '1',
  chainId: 1
} as const;

export interface AuthorizationInput {
  readonly fid: string;
  readonly publicKey: string;
  readonly custody: string;
  readonly currentUserNonce: number;
  readonly timestamp: number;
}

function uint32(value: number, label: string): number {
  if (!Number.isInteger(value) ||
      value < 0 ||
      value > MAX_UINT32) {
    throw new Error(`Invalid ${label}`);
  }

  return value;
}

export function createReactionAuthorization(
  input: AuthorizationInput
) {
  if (typeof input.fid !== 'string' ||
      !/^[1-9][0-9]{0,19}$/.test(input.fid)) {
    throw new Error('Invalid FID');
  }

  const fid = BigInt(input.fid);

  if (fid > MAX_UINT64) {
    throw new Error('FID exceeds uint64');
  }

  if (!/^0x[0-9a-f]{64}$/.test(input.publicKey)) {
    throw new Error('Invalid posting public key');
  }

  if (!/^0x[0-9a-f]{40}$/i.test(input.custody) ||
      /^0x0{40}$/i.test(input.custody)) {
    throw new Error('Invalid custody address');
  }

  const key = input.publicKey as Hex;
  const custody = input.custody.toLowerCase() as Address;

  const nonce = uint32(
    uint32(input.currentUserNonce, 'user nonce') + 1,
    'next nonce'
  );

  const timestamp = uint32(input.timestamp, 'timestamp');

  if (timestamp === 0) {
    throw new Error('Invalid timestamp');
  }

  const deadline = uint32(timestamp + 300, 'deadline');

  const request = {
    domain: { ...domain },
    types: {
      SignedKeyRequest: [
        { name: 'requestFid', type: 'uint256' },
        { name: 'key', type: 'bytes' },
        { name: 'deadline', type: 'uint256' }
      ]
    },
    primaryType: 'SignedKeyRequest',
    message: {
      requestFid: fid,
      key,
      deadline: BigInt(deadline)
    }
  } as const;

  const keyAdd = {
    domain: { ...domain },
    types: {
      KeyAdd: [
        { name: 'fid', type: 'uint256' },
        { name: 'key', type: 'bytes' },
        { name: 'keyType', type: 'uint32' },
        { name: 'scopes', type: 'uint32[]' },
        { name: 'ttl', type: 'uint32' },
        { name: 'nonce', type: 'uint32' },
        { name: 'deadline', type: 'uint256' }
      ]
    },
    primaryType: 'KeyAdd',
    message: {
      fid,
      key,
      keyType: 1,
      scopes: REACTION_SCOPES,
      ttl: REACTION_KEY_TTL,
      nonce,
      deadline: BigInt(deadline)
    }
  } as const;

  return {
    custody,
    nonce,
    deadline,
    request,
    keyAdd
  };
}

export async function verifyReactionAuthorization(
  input: AuthorizationInput,
  requestSignature: Hex,
  custodySignature: Hex,
  now: number
) {
  const auth = createReactionAuthorization(input);

  uint32(now, 'verification timestamp');

  if (now < input.timestamp || now >= auth.deadline) {
    throw new Error('Authorization expired or not yet valid');
  }

  for (const signature of [
    requestSignature, custodySignature
  ]) {
    if (!/^0x[0-9a-fA-F]{130}$/.test(signature) ||
        !/^(00|01|1b|1c)$/i.test(signature.slice(-2))) {
      throw new Error('Invalid custody signature format');
    }
  }

  const [requestSigner, custodySigner] = await Promise.all([
    recoverTypedDataAddress({
      ...auth.request,
      signature: requestSignature
    }),
    recoverTypedDataAddress({
      ...auth.keyAdd,
      signature: custodySignature
    })
  ]);

  if (requestSigner.toLowerCase() !== auth.custody ||
      custodySigner.toLowerCase() !== auth.custody) {
    throw new Error('Authorization custody mismatch');
  }

  const metadata = encodeAbiParameters(
    [{
      type: 'tuple',
      components: [
        { name: 'requestFid', type: 'uint256' },
        { name: 'requestSigner', type: 'address' },
        { name: 'signature', type: 'bytes' },
        { name: 'deadline', type: 'uint256' }
      ]
    }],
    [{
      requestFid: auth.request.message.requestFid,
      requestSigner: auth.custody,
      signature: requestSignature,
      deadline: BigInt(auth.deadline)
    }]
  );

  return {
    nonce: auth.nonce,
    deadline: auth.deadline,
    metadata,
    custodySignature
  };
}
