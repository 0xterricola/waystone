import { identityId } from '../auth/identity';

import {
  resolveHypersnapCustody
} from '../auth/hypersnapRegistry';

import {
  WORLD_CREDENTIAL_DOMAIN,
  MAX_CREDENTIAL_AGE,
  encodeWorldCredential,
  type WorldCredential,
  type VerifyWorldOwnership
} from './credential';

import {
  WORLD_AUDIENCE,
  WORLD_CONTENT_TOPIC,
  WORLD_VERSION
} from './protocol';

type UnsignedCredential = Omit<
  WorldCredential,
  'signature'
>;

type ResolveCustody = (
  address: string,
  signal: AbortSignal
) => Promise<{ fid: string }>;

export function buildHypersnapWorldMessage(
  credential: UnsignedCredential
): string {
  if (credential.network !== 'hypersnap') {
    throw new Error('Invalid World identity network');
  }

  identityId({
    network: credential.network,
    fid: credential.fid
  });

  if (
    typeof credential.proof !== 'string' ||
    !/^0x[0-9a-f]{40}$/.test(credential.proof) ||
    /^0x0{40}$/.test(credential.proof) ||
    typeof credential.publicKey !== 'string' ||
    !/^04[0-9a-f]{128}$/.test(credential.publicKey) ||
    typeof credential.joinId !== 'string' ||
    !/^[0-9a-f]{64}$/.test(credential.joinId) ||
    !Number.isSafeInteger(credential.issuedAt) ||
    !Number.isSafeInteger(credential.expiresAt) ||
    credential.issuedAt <= 0 ||
    credential.expiresAt <= credential.issuedAt ||
    credential.expiresAt - credential.issuedAt >
      MAX_CREDENTIAL_AGE
  ) {
    throw new Error('Invalid World authorization fields');
  }

  return [
    'Waystone requests World authorization.',
    '',
    'Authorize public multiplayer world occupancy.',
    'Your account, wallet address, signed authorization',
    'and selected world will be publicly disclosed.',
    'Public network observers may retain this information.',
    'World transitions may be correlated with your account.',
    'This authorization does not grant Tavern permissions.',
    '',
    'No blockchain transactions, token transfers,',
    'or social-feed publishing permissions.',
    '',
    `Domain: ${WORLD_CREDENTIAL_DOMAIN}`,
    `Version: ${WORLD_VERSION}`,
    `Audience: ${WORLD_AUDIENCE}`,
    `Topic: ${WORLD_CONTENT_TOPIC}`,
    'Network: Hypersnap',
    `Account: ${credential.fid}`,
    `Wallet: ${credential.proof}`,
    `Session Key: ${credential.publicKey}`,
    `Join ID: ${credential.joinId}`,
    `Issued At: ${new Date(
      credential.issuedAt
    ).toISOString()}`,
    `Expiration: ${new Date(
      credential.expiresAt
    ).toISOString()}`
  ].join('\n');
}

export function createHypersnapWorldVerifier(
  resolveCustody: ResolveCustody =
    resolveHypersnapCustody,
  clock: () => number = Date.now
): VerifyWorldOwnership {
  return async (credential, signal) => {
    signal.throwIfAborted();

    const snapshot = Object.freeze({
      ...credential
    });

    encodeWorldCredential(snapshot, clock());

    const message =
      buildHypersnapWorldMessage(snapshot);

    const { recoverMessageAddress } =
      await import('viem');

    signal.throwIfAborted();

    const recovered = await recoverMessageAddress({
      message,
      signature: snapshot.signature as `0x${string}`
    });

    signal.throwIfAborted();

    if (
      recovered.toLowerCase() !== snapshot.proof
    ) {
      throw new Error('World wallet signature mismatch');
    }

    const record = await resolveCustody(
      snapshot.proof,
      signal
    );

    signal.throwIfAborted();

    if (record.fid !== snapshot.fid) {
      throw new Error('World custody identity mismatch');
    }

    encodeWorldCredential(snapshot, clock());

    return Object.freeze({
      network: snapshot.network,
      fid: record.fid,
      publicKey: snapshot.publicKey,
      joinId: snapshot.joinId,
      issuedAt: snapshot.issuedAt,
      expiresAt: snapshot.expiresAt
    });
  };
}
