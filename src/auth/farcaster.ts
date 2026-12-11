import type { AppClient } from '@farcaster/auth-client';

import {
  createSessionKey,
  identityId,
  identityNonce,
  MAX_PROOF_AGE,
  type PlayerIdentity,
  type SessionKey
} from './identity';

export interface FarcasterProof {
  network: 'farcaster';
  version: 1;
  publicKey: string;
  challenge: string;
  message: string;
  signature: `0x${string}`;
}

export interface FarcasterSession {
  identity: PlayerIdentity;
  key: SessionKey;
  proof: FarcasterProof;
  expiresAt: number;
}

export interface FarcasterAttempt {
  client: AppClient;
  key: SessionKey;
  channelToken: string;
  url: string;
  nonce: string;
  audience: string;
  expiresAt: number;
  deadline: number;
}

const LOGIN_TIMEOUT = 5 * 60_000;

async function authClient(): Promise<AppClient> {
  const { createAppClient, viemConnector } =
    await import('@farcaster/auth-client');

  return createAppClient({
    ethereum: viemConnector({
      rpcUrl: 'https://mainnet.optimism.io'
    })
  });
}

export function validateFarcasterSignInUrl(
  value: string,
  channelToken: string
): string {
  if (
    typeof value !== 'string' ||
    value.length > 2048 ||
    typeof channelToken !== 'string' ||
    !channelToken ||
    channelToken.length > 1024
  ) {
    throw new Error('Invalid Farcaster sign-in link');
  }

  let url: URL;

  try {
    url = new URL(value);
  } catch {
    throw new Error('Invalid Farcaster sign-in link');
  }

  if (
    url.origin !== 'https://farcaster.xyz' ||
    url.pathname !== '/~/siwf' ||
    url.username ||
    url.password ||
    url.hash ||
    [...url.searchParams.keys()].length !== 1 ||
    url.searchParams.get('channelToken') !== channelToken
  ) {
    throw new Error('Untrusted Farcaster sign-in link');
  }

  return url.href;
}

export async function beginFarcasterSignIn(
  audience: string
): Promise<FarcasterAttempt> {
  const uri = new URL(audience);

  if (uri.protocol !== 'https:') {
    throw new Error('Authentication requires HTTPS');
  }

  const client = await authClient();
  const key = await createSessionKey();

  const nonce = await identityNonce(
    'farcaster',
    audience,
    key.publicKey,
    key.challenge
  );

  const now = Date.now();
  const expiresAt = now + MAX_PROOF_AGE;

  const result = await client.createChannel({
    domain: uri.host,
    siweUri: audience,
    nonce,
    expirationTime: new Date(expiresAt).toISOString(),
    acceptAuthAddress: true
  });

  if (result.isError || !result.response.ok) {
    throw new Error('Could not create sign-in request');
  }

  if (result.data.nonce !== nonce) {
    throw new Error('Authentication challenge mismatch');
  }

  if (typeof result.data.channelToken !== 'string' ||
      !result.data.channelToken ||
      typeof result.data.url !== 'string') {
    throw new Error('Invalid authentication response');
  }

  return {
    client,
    key,
    channelToken: result.data.channelToken,
    url: validateFarcasterSignInUrl(
      result.data.url,
      result.data.channelToken
    ),
    nonce,
    audience,
    expiresAt,
    deadline: now + LOGIN_TIMEOUT
  };
}

export async function verifyFarcasterProof(
  proof: FarcasterProof,
  audience: string,
  client?: AppClient
): Promise<{
  identity: PlayerIdentity;
  expiresAt: number;
}> {
  if (
    proof.network !== 'farcaster' ||
    proof.version !== 1 ||
    typeof proof.message !== 'string' ||
    proof.message.length > 8192 ||
    typeof proof.signature !== 'string' ||
    !/^0x(?:[0-9a-fA-F]{2}){1,2048}$/.test(proof.signature)
  ) {
    throw new Error('Invalid Farcaster proof');
  }

  const uri = new URL(audience);

  if (uri.protocol !== 'https:') {
    throw new Error('Authentication requires HTTPS');
  }

  const nonce = await identityNonce(
    'farcaster',
    audience,
    proof.publicKey,
    proof.challenge
  );

  const verifier = client ?? await authClient();

  const result = await verifier.verifySignInMessage({
    nonce,
    domain: uri.host,
    message: proof.message,
    signature: proof.signature,
    acceptAuthAddress: true
  });

  if (result.isError || !result.success) {
    throw new Error('Farcaster identity verification failed');
  }

  const now = Date.now();
  const issuedAt = result.data.issuedAt?.getTime();
  const expiresAt = result.data.expirationTime?.getTime();

  if (
    result.data.uri !== audience ||
    issuedAt === undefined ||
    expiresAt === undefined ||
    !Number.isFinite(issuedAt) ||
    !Number.isFinite(expiresAt) ||
    issuedAt > now ||
    expiresAt <= now ||
    expiresAt <= issuedAt ||
    expiresAt - issuedAt > MAX_PROOF_AGE ||
    now - issuedAt > MAX_PROOF_AGE
  ) {
    throw new Error('Invalid or expired authentication proof');
  }

  if (
    !Number.isSafeInteger(result.fid) ||
    result.fid <= 0
  ) {
    throw new Error('Invalid Farcaster account identifier');
  }

  const identity: PlayerIdentity = {
    network: 'farcaster',
    fid: String(result.fid)
  };

  identityId(identity);

  return { identity, expiresAt };
}

export async function pollFarcasterSignIn(
  attempt: FarcasterAttempt,
  signal: AbortSignal
): Promise<FarcasterSession | null> {
  signal.throwIfAborted();

  if (Date.now() >= attempt.deadline) {
    throw new Error('Sign-in request expired');
  }

  const status = await attempt.client.status({
    channelToken: attempt.channelToken
  });

  signal.throwIfAborted();

  if (status.isError || !status.response.ok) {
    throw new Error('Could not check sign-in status');
  }

  if (status.data.state === 'pending') return null;

  if (
    status.data.state !== 'completed' ||
    status.data.nonce !== attempt.nonce ||
    !status.data.message ||
    !status.data.signature
  ) {
    throw new Error('Invalid sign-in completion');
  }

  const proof: FarcasterProof = {
    network: 'farcaster',
    version: 1,
    publicKey: attempt.key.publicKey,
    challenge: attempt.key.challenge,
    message: status.data.message,
    signature: status.data.signature
  };

  const verified = await verifyFarcasterProof(
    proof,
    attempt.audience,
    attempt.client
  );

  signal.throwIfAborted();

  if (
    Date.now() >= attempt.deadline ||
    verified.expiresAt > attempt.expiresAt
  ) {
    throw new Error('Sign-in request expired or altered');
  }

  return {
    ...verified,
    key: attempt.key,
    proof
  };
}
