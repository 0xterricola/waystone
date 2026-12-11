export type IdentityNetwork = 'farcaster' | 'hypersnap';

export interface PlayerIdentity {
  network: IdentityNetwork;
  fid: string;
}

export interface SessionKey {
  privateKey: CryptoKey;
  publicKey: string;
  challenge: string;
}

export const PROOF_VERSION = 1;
export const MAX_PROOF_AGE = 24 * 60 * 60 * 1000;

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, byte =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

export function identityId(identity: PlayerIdentity): string {
  if (
    identity.network !== 'farcaster' &&
    identity.network !== 'hypersnap'
  ) {
    throw new Error('Invalid identity network');
  }

  if (
    !/^[1-9][0-9]{0,19}$/.test(identity.fid) ||
    BigInt(identity.fid) > 18446744073709551615n
  ) {
    throw new Error('Invalid account identifier');
  }

  return `${identity.network}:${identity.fid}`;
}

export async function createSessionKey(): Promise<SessionKey> {
  const pair = await crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify']
  );

  const publicKey = hex(new Uint8Array(
    await crypto.subtle.exportKey('raw', pair.publicKey)
  ));

  const challenge = hex(
    crypto.getRandomValues(new Uint8Array(32))
  );

  return {
    privateKey: pair.privateKey,
    publicKey,
    challenge
  };
}

export async function identityNonce(
  network: IdentityNetwork,
  audience: string,
  publicKey: string,
  challenge: string
): Promise<string> {
  if (network !== 'farcaster' && network !== 'hypersnap') {
    throw new Error('Invalid identity network');
  }

  if (!/^04[0-9a-f]{128}$/.test(publicKey)) {
    throw new Error('Invalid session public key');
  }

  if (!/^[0-9a-f]{64}$/.test(challenge)) {
    throw new Error('Invalid challenge');
  }

  if (!audience || audience.length > 512) {
    throw new Error('Invalid authentication audience');
  }

  const payload = new TextEncoder().encode(
    JSON.stringify([
      'waystone:identity',
      PROOF_VERSION,
      network,
      audience,
      publicKey,
      challenge
    ])
  );

  return hex(new Uint8Array(
    await crypto.subtle.digest('SHA-256', payload)
  ));
}
