import { identityId } from '../auth/identity';

import {
  resolveHypersnapCustody
} from '../auth/hypersnapRegistry';

import {
  CREDENTIAL_DOMAIN,
  CREDENTIAL_VERSION,
  MAX_CREDENTIAL_AGE,
  encodeTavernCredential,
  type TavernCredential,
  type VerifyOwnership
} from './credential';

import {
  TAVERN_AUDIENCE,
  TAVERN_CONTENT_TOPIC
} from './protocol';

type UnsignedCredential = Omit<
  TavernCredential,
  'signature'
>;

type ResolveCustody = (
  address: string,
  signal: AbortSignal
) => Promise<{ fid: string }>;

export function buildHypersnapTavernMessage(
  credential: UnsignedCredential
): string {
  if (credential.network !== 'hypersnap') {
    throw new Error('Invalid Tavern identity network');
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
    throw new Error('Invalid Tavern authorization fields');
  }

  return [
    'Waystone requests Tavern authorization.',
    '',
    'Authorize public presence and Tavern conversations.',
    'Your account, wallet address and signed authorization',
    'will be disclosed to other Tavern participants.',
    'Public network observers may retain this information.',
    '',
    'No blockchain transactions, token transfers,',
    'or social-feed publishing permissions.',
    '',
    `Domain: ${CREDENTIAL_DOMAIN}`,
    `Version: ${CREDENTIAL_VERSION}`,
    `Audience: ${TAVERN_AUDIENCE}`,
    `Topic: ${TAVERN_CONTENT_TOPIC}`,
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

export function createHypersnapTavernVerifier(
  resolveCustody: ResolveCustody =
    resolveHypersnapCustody,
  clock: () => number = Date.now
): VerifyOwnership {
  return async (credential, signal) => {
    signal.throwIfAborted();

    const snapshot = Object.freeze({
      ...credential
    });

    encodeTavernCredential(snapshot, clock());

    const message =
      buildHypersnapTavernMessage(snapshot);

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
      throw new Error('Tavern wallet signature mismatch');
    }

    const record = await resolveCustody(
      snapshot.proof,
      signal
    );

    signal.throwIfAborted();

    if (record.fid !== snapshot.fid) {
      throw new Error('Tavern custody identity mismatch');
    }

    encodeTavernCredential(snapshot, clock());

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
