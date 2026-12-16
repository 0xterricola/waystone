import {
  identityId,
  type PlayerIdentity
} from '../auth/identity';

import {
  TAVERN_AUDIENCE,
  TAVERN_CONTENT_TOPIC
} from './protocol';

export const PRIVATE_KEY_AGREEMENT_DOMAIN =
  'waystone:tavern:private:key-agreement';

export const PRIVATE_KEY_AGREEMENT_VERSION = 1;

export interface PrivateSessionBinding
  extends PlayerIdentity {
  readonly joinId: string;
  readonly credentialDigest: string;
  readonly encryptionPublicKey: string;
}

const encoder = new TextEncoder();

function hex(bytes: Uint8Array): string {
  return Array.from(
    bytes,
    byte => byte.toString(16).padStart(2, '0')
  ).join('');
}

function unhex(value: string) {
  const bytes = new Uint8Array(value.length / 2);

  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(
      value.slice(i * 2, i * 2 + 2),
      16
    );
  }

  return bytes;
}

export function validateEncryptionPublicKey(
  value: unknown
): asserts value is string {
  if (
    typeof value !== 'string' ||
    !/^04[0-9a-f]{128}$/.test(value)
  ) {
    throw new Error('Invalid encryption public key');
  }
}

function bindingFields(
  binding: PrivateSessionBinding
) {
  if (
    typeof binding.fid !== 'string' ||
    typeof binding.joinId !== 'string' ||
    !/^[0-9a-f]{64}$/.test(binding.joinId) ||
    typeof binding.credentialDigest !== 'string' ||
    !/^[0-9a-f]{64}$/.test(
      binding.credentialDigest
    )
  ) {
    throw new Error('Invalid private session binding');
  }

  const identity = identityId(binding);

  validateEncryptionPublicKey(
    binding.encryptionPublicKey
  );

  return [
    identity,
    binding.joinId,
    binding.credentialDigest,
    binding.encryptionPublicKey
  ] as const;
}

export function privateKeyTranscript(
  sender: PrivateSessionBinding,
  recipient: PrivateSessionBinding
): string {
  const from = bindingFields(sender);
  const to = bindingFields(recipient);

  if (
    from[0] === to[0] &&
    from[1] === to[1]
  ) {
    throw new Error('Private session cannot target itself');
  }

  if (
    sender.encryptionPublicKey ===
    recipient.encryptionPublicKey
  ) {
    throw new Error('Encryption key reuse across sessions');
  }

  return JSON.stringify([
    PRIVATE_KEY_AGREEMENT_DOMAIN,
    PRIVATE_KEY_AGREEMENT_VERSION,
    TAVERN_AUDIENCE,
    TAVERN_CONTENT_TOPIC,
    from,
    to
  ]);
}

export async function importEncryptionPublicKey(
  value: string
): Promise<CryptoKey> {
  validateEncryptionPublicKey(value);

  // WebCrypto additionally validates the curve point.
  return crypto.subtle.importKey(
    'raw',
    unhex(value),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
}

/**
 * Owns a dedicated ephemeral ECDH keypair.
 *
 * This primitive does not establish account ownership.
 * Callers must supply authenticated session bindings.
 */
export async function createPrivateSessionKeys(
  signal: AbortSignal
) {
  signal.throwIfAborted();

  const pair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits']
  );

  signal.throwIfAborted();

  const publicKey = hex(new Uint8Array(
    await crypto.subtle.exportKey(
      'raw',
      pair.publicKey
    )
  ));

  signal.throwIfAborted();

  let privateKey: CryptoKey | null =
    pair.privateKey;

  function dispose(): void {
    privateKey = null;
    signal.removeEventListener('abort', dispose);
  }

  signal.addEventListener('abort', dispose, {
    once: true
  });

  function requireActive(): CryptoKey {
    signal.throwIfAborted();

    if (!privateKey) {
      throw new Error('Private session keys disposed');
    }

    return privateKey;
  }

  async function derive(
    own: PrivateSessionBinding,
    peer: PrivateSessionBinding,
    direction: 'send' | 'receive'
  ): Promise<CryptoKey> {
    requireActive();

    if (
      direction !== 'send' &&
      direction !== 'receive'
    ) {
      throw new Error('Invalid encryption direction');
    }

    if (own.encryptionPublicKey !== publicKey) {
      throw new Error('Local encryption binding mismatch');
    }

    const transcript = direction === 'send'
      ? privateKeyTranscript(own, peer)
      : privateKeyTranscript(peer, own);

    const remoteKey =
      await importEncryptionPublicKey(
        peer.encryptionPublicKey
      );

    const shared = new Uint8Array(
      await crypto.subtle.deriveBits(
        {
          name: 'ECDH',
          public: remoteKey
        },
        requireActive(),
        256
      )
    );

    try {
      requireActive();

      const material =
        await crypto.subtle.importKey(
          'raw',
          shared,
          'HKDF',
          false,
          ['deriveKey']
        );

      const salt = await crypto.subtle.digest(
        'SHA-256',
        encoder.encode(transcript)
      );

      requireActive();

      const result =
        await crypto.subtle.deriveKey(
          {
            name: 'HKDF',
            hash: 'SHA-256',
            salt,
            info: encoder.encode(
              PRIVATE_KEY_AGREEMENT_DOMAIN +
              ':aes-256-gcm:v1'
            )
          },
          material,
          {
            name: 'AES-GCM',
            length: 256
          },
          false,
          direction === 'send'
            ? ['encrypt']
            : ['decrypt']
        );

      requireActive();

      return result;
    } finally {
      shared.fill(0);
    }
  }

  return Object.freeze({
    publicKey,
    derive,
    isActive: () =>
      privateKey !== null && !signal.aborted,
    dispose
  });
}

export function sameBinding(
  a: PrivateSessionBinding,
  b: PrivateSessionBinding
): boolean {
  return (
    a.network === b.network &&
    a.fid === b.fid &&
    a.joinId === b.joinId &&
    a.credentialDigest === b.credentialDigest &&
    a.encryptionPublicKey === b.encryptionPublicKey
  );
}
