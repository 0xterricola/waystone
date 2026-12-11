import {
  createSessionKey,
  identityId,
  identityNonce,
  MAX_PROOF_AGE,
  type PlayerIdentity,
  type SessionKey
} from './identity';

import {
  resolveHypersnapCustody
} from './hypersnapRegistry';

export interface WalletProvider {
  request(args: {
    method: string;
    params?: unknown[];
  }): Promise<unknown>;
}

export interface HypersnapProof {
  network: 'hypersnap';
  version: 1;
  fid: string;
  address: string;
  publicKey: string;
  challenge: string;
  issuedAt: number;
  expiresAt: number;
  signature: `0x${string}`;
}

export interface HypersnapSession {
  identity: PlayerIdentity;
  key: SessionKey;
  proof: HypersnapProof;
  expiresAt: number;
}

type UnsignedProof = Omit<HypersnapProof, 'signature'>;

function normalizeAddress(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^0x[0-9a-f]{40}$/i.test(value) ||
    /^0x0{40}$/i.test(value)
  ) {
    throw new Error('Invalid wallet address');
  }

  return value.toLowerCase();
}

export async function buildHypersnapMessage(
  proof: UnsignedProof,
  audience: string
): Promise<string> {
  const uri = new URL(audience);

  if (
    uri.protocol !== 'https:' ||
    uri.username ||
    uri.password
  ) {
    throw new Error('Authentication requires HTTPS');
  }

  if (
    proof.network !== 'hypersnap' ||
    proof.version !== 1
  ) {
    throw new Error('Invalid authentication proof');
  }

  identityId({
    network: 'hypersnap',
    fid: proof.fid
  });

  const address = normalizeAddress(proof.address);

  if (
    !Number.isSafeInteger(proof.issuedAt) ||
    !Number.isSafeInteger(proof.expiresAt) ||
    proof.expiresAt <= proof.issuedAt ||
    proof.expiresAt - proof.issuedAt > MAX_PROOF_AGE
  ) {
    throw new Error('Invalid proof lifetime');
  }

  const nonce = await identityNonce(
    'hypersnap',
    audience,
    proof.publicKey,
    proof.challenge
  );

  return [
    'Waystone requests identity authentication.',
    '',
    'Read-only sign-in. No transactions or posting permissions.',
    '',
    'Version: 1',
    'Network: Hypersnap',
    `Account: ${proof.fid}`,
    `Wallet: ${address}`,
    `Audience: ${audience}`,
    `Nonce: ${nonce}`,
    `Issued At: ${new Date(proof.issuedAt).toISOString()}`,
    `Expiration: ${new Date(proof.expiresAt).toISOString()}`
  ].join('\n');
}

export async function verifyHypersnapProof(
  proof: HypersnapProof,
  audience: string,
  signal: AbortSignal
): Promise<{
  identity: PlayerIdentity;
  expiresAt: number;
}> {
  signal.throwIfAborted();

  const message = await buildHypersnapMessage(
    proof, audience
  );

  if (
    proof.issuedAt > Date.now() ||
    proof.expiresAt <= Date.now()
  ) {
    throw new Error('Invalid or expired proof');
  }

  if (
    typeof proof.signature !== 'string' ||
    !/^0x[0-9a-f]{130}$/i.test(proof.signature)
  ) {
    throw new Error('Invalid wallet signature');
  }

  const { recoverMessageAddress } = await import('viem');

  const recovered = await recoverMessageAddress({
    message,
    signature: proof.signature
  });

  const address = normalizeAddress(proof.address);

  if (recovered.toLowerCase() !== address) {
    throw new Error('Wallet signature mismatch');
  }

  signal.throwIfAborted();

  const record = await resolveHypersnapCustody(
    address, signal
  );

  signal.throwIfAborted();

  if (record.fid !== proof.fid) {
    throw new Error('Hypersnap identity mismatch');
  }

  if (proof.expiresAt <= Date.now()) {
    throw new Error('Authentication proof expired');
  }

  return {
    identity: {
      network: 'hypersnap',
      fid: record.fid
    },
    expiresAt: proof.expiresAt
  };
}

export async function signInHypersnap(
  provider: WalletProvider,
  audience: string,
  signal: AbortSignal
): Promise<HypersnapSession> {
  signal.throwIfAborted();

  const loginSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(5 * 60_000)
  ]);

  const accounts = await provider.request({
    method: 'eth_requestAccounts'
  });

  loginSignal.throwIfAborted();

  if (!Array.isArray(accounts) || !accounts.length) {
    throw new Error('No wallet connected');
  }

  const address = normalizeAddress(accounts[0]);

  const record = await resolveHypersnapCustody(
    address, loginSignal
  );

  const key = await createSessionKey();

  const issuedAt = Date.now();

  const unsigned: UnsignedProof = {
    network: 'hypersnap',
    version: 1,
    fid: record.fid,
    address,
    publicKey: key.publicKey,
    challenge: key.challenge,
    issuedAt,
    expiresAt: issuedAt + MAX_PROOF_AGE
  };

  const message = await buildHypersnapMessage(
    unsigned, audience
  );

  const { stringToHex } = await import('viem');

  loginSignal.throwIfAborted();

  const signature = await provider.request({
    method: 'personal_sign',
    params: [stringToHex(message), address]
  });

  loginSignal.throwIfAborted();

  if (
    typeof signature !== 'string' ||
    !/^0x[0-9a-f]{130}$/i.test(signature)
  ) {
    throw new Error('Invalid wallet signature');
  }

  const proof: HypersnapProof = {
    ...unsigned,
    signature: signature as `0x${string}`
  };

  const verified = await verifyHypersnapProof(
    proof, audience, loginSignal
  );

  loginSignal.throwIfAborted();

  return {
    ...verified,
    key,
    proof
  };
}
