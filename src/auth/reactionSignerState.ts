const MAX_UINT32 = 4294967295;
const MAX_UINT64 = 18446744073709551615n;

export interface SignerNonces {
  readonly user: number;
  readonly requester: number;
}

export interface ExpectedSigner {
  readonly fid: string;
  readonly publicKey: string;
  readonly nonce: number;
}

export interface ConfirmedSigner {
  readonly fid: string;
  readonly publicKey: string;
  readonly nonce: number;
  readonly addedAt: number;
  readonly lastUsedAt: number;
  readonly expiresAt: number;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' ||
      Array.isArray(value)) {
    throw new Error('Invalid signer response');
  }

  return value as Record<string, unknown>;
}

function fid(value: unknown): string {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new Error('Unsafe numeric FID');
    }

    value = String(value);
  }

  if (typeof value !== 'string' ||
      !/^[1-9][0-9]{0,19}$/.test(value) ||
      BigInt(value) > MAX_UINT64) {
    throw new Error('Invalid FID');
  }

  return value;
}

function nonce(value: unknown): number {
  if (typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < 0 ||
      value > MAX_UINT32) {
    throw new Error('Invalid signer nonce');
  }

  return value;
}

function timestamp(value: unknown): number {
  if (typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value <= 0) {
    throw new Error('Invalid signer timestamp');
  }

  return value;
}

function publicKey(value: unknown): string {
  if (typeof value !== 'string' ||
      !/^0x[0-9a-fA-F]{64}$/.test(value)) {
    throw new Error('Invalid signer public key');
  }

  return value.toLowerCase();
}

export function signerNoncePath(account: string): string {
  const id = fid(account);

  return `/v1/signersByFid?fid=${id}&pageSize=1` +
    `&requester_fids[0]=${id}`;
}

export function parseSignerNonces(
  payload: unknown,
  account: string
): SignerNonces {
  const id = fid(account);
  const data = record(payload);
  const requesters = record(data.requesterFidNonces);

  if (!Object.prototype.hasOwnProperty.call(requesters, id)) {
    throw new Error('Missing requester nonce');
  }

  return {
    user: nonce(data.currentUserNonce),
    requester: nonce(requesters[id])
  };
}

export function requireNonceAgreement(
  a: SignerNonces,
  b: SignerNonces
): SignerNonces {
  const left = {
    user: nonce(a.user),
    requester: nonce(a.requester)
  };

  if (left.user !== nonce(b.user) ||
      left.requester !== nonce(b.requester)) {
    throw new Error('Conflicting signer nonces');
  }

  return left;
}

export function nextSignerNonce(current: number): number {
  const value = nonce(current);

  if (value === MAX_UINT32) {
    throw new Error('Signer nonce exhausted');
  }

  return value + 1;
}

export function parseConfirmedSigner(
  payload: unknown,
  expected: ExpectedSigner,
  now: number
): ConfirmedSigner {
  const signer = record(record(payload).signer);
  const account = fid(expected.fid);
  const key = publicKey(expected.publicKey);

  if (fid(signer.fid) !== account ||
      fid(signer.requestFid) !== account ||
      publicKey(signer.key) !== key ||
      signer.source !== 'SIGNER_SOURCE_OFFCHAIN' ||
      signer.keyType !== 1 ||
      nonce(signer.nonce) !== nonce(expected.nonce)) {
    throw new Error('Signer identity mismatch');
  }

  if (!Array.isArray(signer.scopes) ||
      signer.scopes.length !== 6 ||
      !signer.scopes.includes('MESSAGE_TYPE_CAST_ADD') ||
      !signer.scopes.includes('MESSAGE_TYPE_CAST_REMOVE') ||
      !signer.scopes.includes('MESSAGE_TYPE_REACTION_ADD') ||
      !signer.scopes.includes('MESSAGE_TYPE_REACTION_REMOVE') ||
      !signer.scopes.includes('MESSAGE_TYPE_LINK_ADD') ||
      !signer.scopes.includes('MESSAGE_TYPE_LINK_REMOVE')) {
    throw new Error('Unexpected signer scopes');
  }

  if (signer.ttl !== 3600) {
    throw new Error('Unexpected signer TTL');
  }

  const addedAt = timestamp(signer.addedAt);
  const lastUsedAt = timestamp(signer.lastUsedAt);
  const expiresAt = timestamp(signer.expiresAt);
  const current = timestamp(now);

  if (addedAt > lastUsedAt ||
      lastUsedAt > current + 60 ||
      expiresAt !== lastUsedAt + 3600 ||
      expiresAt <= current) {
    throw new Error('Invalid or expired signer lifetime');
  }

  return {
    fid: account,
    publicKey: key,
    nonce: nonce(expected.nonce),
    addedAt,
    lastUsedAt,
    expiresAt
  };
}
