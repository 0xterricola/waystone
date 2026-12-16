import {
  identityId,
  type IdentityNetwork
} from './identity';

export const MAX_CREDENTIAL_AGE = 30 * 60_000;
export const MAX_CREDENTIAL_BYTES = 12 * 1024;

export interface CredentialScope {
  readonly domain: string;
  readonly version: number;
  readonly audience: string;
  readonly topic: string;
}

export interface SessionCredential {
  readonly network: IdentityNetwork;
  readonly fid: string;
  readonly publicKey: string;
  readonly joinId: string;
  readonly issuedAt: number;
  readonly expiresAt: number;

  // Hypersnap: wallet address.
  // Farcaster: signed SIWF message.
  readonly proof: string;
  readonly signature: string;
}


const encoder = new TextEncoder();

export function canonicalCredentialFields(
  credential: SessionCredential,
  now: number,
  scope: CredentialScope
) {
  if (
    !Number.isSafeInteger(now) ||
    now <= 0 ||
    typeof credential.fid !== 'string'
  ) {
    throw new Error('Invalid credential identity or clock');
  }

  identityId({
    network: credential.network,
    fid: credential.fid
  });

  if (
    typeof credential.publicKey !== 'string' ||
    !/^04[0-9a-f]{128}$/.test(credential.publicKey) ||
    typeof credential.joinId !== 'string' ||
    !/^[0-9a-f]{64}$/.test(credential.joinId) ||
    !Number.isSafeInteger(credential.issuedAt) ||
    !Number.isSafeInteger(credential.expiresAt) ||
    credential.issuedAt <= 0 ||
    credential.issuedAt > now ||
    credential.expiresAt <= now ||
    credential.expiresAt <= credential.issuedAt ||
    credential.expiresAt - credential.issuedAt >
      MAX_CREDENTIAL_AGE ||
    typeof credential.proof !== 'string' ||
    typeof credential.signature !== 'string'
  ) {
    throw new Error('Invalid Tavern credential');
  }

  if (credential.network === 'hypersnap') {
    if (
      !/^0x[0-9a-f]{40}$/.test(credential.proof) ||
      /^0x0{40}$/.test(credential.proof) ||
      !/^0x[0-9a-f]{130}$/.test(credential.signature)
    ) {
      throw new Error('Invalid Hypersnap credential proof');
    }
  } else {
    if (
      credential.proof.length === 0 ||
      credential.proof.length > 8192 ||
      !/^0x(?:[0-9a-f]{2}){1,2048}$/.test(
        credential.signature
      )
    ) {
      throw new Error('Invalid Farcaster credential proof');
    }
  }

  return [
    scope.domain,
    scope.version,
    scope.audience,
    scope.topic,
    credential.network,
    credential.fid,
    credential.publicKey,
    credential.joinId,
    credential.issuedAt,
    credential.expiresAt,
    credential.proof,
    credential.signature
  ] as const;
}

export function encodeSessionCredential(
  credential: SessionCredential,
  scope: CredentialScope,
  now = Date.now()
): Uint8Array {
  const bytes = encoder.encode(
    JSON.stringify(canonicalCredentialFields(credential, now, scope))
  );

  if (bytes.byteLength > MAX_CREDENTIAL_BYTES) {
    throw new Error('Tavern credential exceeds size limit');
  }

  return bytes;
}

export function decodeSessionCredential(
  payload: Uint8Array,
  scope: CredentialScope,
  now = Date.now()
): SessionCredential {
  if (
    !(payload instanceof Uint8Array) ||
    payload.byteLength === 0 ||
    payload.byteLength > MAX_CREDENTIAL_BYTES
  ) {
    throw new Error('Invalid Tavern credential size');
  }

  const text = new TextDecoder('utf-8', {
    fatal: true,
    ignoreBOM: true
  }).decode(payload);

  const frame: unknown = JSON.parse(text);

  if (
    !Array.isArray(frame) ||
    frame.length !== 12 ||
    frame[0] !== scope.domain ||
    frame[1] !== scope.version ||
    frame[2] !== scope.audience ||
    frame[3] !== scope.topic
  ) {
    throw new Error('Invalid Tavern credential frame');
  }

  const credential: SessionCredential = Object.freeze({
    network: frame[4],
    fid: frame[5],
    publicKey: frame[6],
    joinId: frame[7],
    issuedAt: frame[8],
    expiresAt: frame[9],
    proof: frame[10],
    signature: frame[11]
  });

  if (
    JSON.stringify(
      canonicalCredentialFields(credential, now, scope)
    ) !== text
  ) {
    throw new Error('Noncanonical credential encoding');
  }

  return credential;
}
