import type { AppClient } from '@farcaster/auth-client';

import {
  encodeTavernCredential,
  CREDENTIAL_DOMAIN,
  CREDENTIAL_VERSION,
  type VerifyOwnership
} from './credential';

import {
  TAVERN_AUDIENCE,
  TAVERN_CONTENT_TOPIC
} from './protocol';

type VerificationClient = Pick<
  AppClient,
  'verifySignInMessage'
>;

async function loadVerificationClient():
  Promise<VerificationClient> {
  const { createAppClient, viemConnector } =
    await import('@farcaster/auth-client');

  return createAppClient({
    ethereum: viemConnector({
      rpcUrl: 'https://mainnet.optimism.io'
    })
  });
}

export async function createFarcasterTavernNonce(
  publicKey: string,
  joinId: string
): Promise<string> {
  if (
    typeof publicKey !== 'string' ||
    !/^04[0-9a-f]{128}$/.test(publicKey) ||
    typeof joinId !== 'string' ||
    !/^[0-9a-f]{64}$/.test(joinId)
  ) {
    throw new Error('Invalid Tavern key challenge');
  }

  const bytes = new TextEncoder().encode(
    JSON.stringify([
      CREDENTIAL_DOMAIN,
      CREDENTIAL_VERSION,
      'farcaster',
      TAVERN_AUDIENCE,
      TAVERN_CONTENT_TOPIC,
      publicKey,
      joinId
    ])
  );

  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-256', bytes)
  );

  return Array.from(
    digest,
    byte => byte.toString(16).padStart(2, '0')
  ).join('');
}

export function createFarcasterTavernVerifier(
  loadClient: () => Promise<VerificationClient> =
    loadVerificationClient,
  clock: () => number = Date.now
): VerifyOwnership {
  return async (credential, signal) => {
    signal.throwIfAborted();

    const snapshot = Object.freeze({
      ...credential
    });

    if (snapshot.network !== 'farcaster') {
      throw new Error('Invalid Tavern identity network');
    }

    encodeTavernCredential(snapshot, clock());

    const nonce = await createFarcasterTavernNonce(
      snapshot.publicKey,
      snapshot.joinId
    );

    signal.throwIfAborted();

    const client = await loadClient();

    signal.throwIfAborted();

    const result = await client.verifySignInMessage({
      nonce,
      domain: new URL(TAVERN_AUDIENCE).host,
      message: snapshot.proof,
      signature: snapshot.signature as `0x${string}`,
      acceptAuthAddress: true
    });

    signal.throwIfAborted();

    if (result.isError || !result.success) {
      throw new Error(
        'Farcaster Tavern ownership verification failed'
      );
    }

    const issuedAt =
      result.data.issuedAt?.getTime();

    const expiresAt =
      result.data.expirationTime?.getTime();

    if (
      result.data.uri !== TAVERN_AUDIENCE ||
      issuedAt !== snapshot.issuedAt ||
      expiresAt !== snapshot.expiresAt
    ) {
      throw new Error(
        'Farcaster Tavern signed authorization mismatch'
      );
    }

    if (
      !Number.isSafeInteger(result.fid) ||
      result.fid <= 0 ||
      String(result.fid) !== snapshot.fid
    ) {
      throw new Error(
        'Farcaster Tavern identity mismatch'
      );
    }

    encodeTavernCredential(snapshot, clock());

    return Object.freeze({
      network: 'farcaster' as const,
      fid: String(result.fid),
      publicKey: snapshot.publicKey,
      joinId: snapshot.joinId,
      issuedAt: snapshot.issuedAt,
      expiresAt: snapshot.expiresAt
    });
  };
}
