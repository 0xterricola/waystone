export interface PostingKey {
  readonly publicKey: string;
  readonly disposed: boolean;
  signDigest(digest: Uint8Array): Promise<Uint8Array>;
  dispose(): void;
}

function hex(bytes: Uint8Array): string {
  return '0x' + Array.from(
    bytes,
    byte => byte.toString(16).padStart(2, '0')
  ).join('');
}

export async function createPostingKey(): Promise<PostingKey> {
  const pair = await crypto.subtle.generateKey(
    'Ed25519',
    false,
    ['sign', 'verify']
  ) as CryptoKeyPair;

  if (pair.privateKey.extractable) {
    throw new Error('Posting key must be non-exportable');
  }

  const raw = new Uint8Array(
    await crypto.subtle.exportKey('raw', pair.publicKey)
  );

  if (raw.byteLength !== 32) {
    throw new Error('Invalid Ed25519 public key');
  }

  let privateKey: CryptoKey | null = pair.privateKey;

  return Object.freeze({
    publicKey: hex(raw),

    get disposed(): boolean {
      return privateKey === null;
    },

    async signDigest(
      digest: Uint8Array
    ): Promise<Uint8Array> {
      if (!privateKey) {
        throw new Error('Posting key disposed');
      }

      if (!(digest instanceof Uint8Array) ||
          digest.byteLength !== 20) {
        throw new Error('Expected a 20-byte message digest');
      }

      const input = new Uint8Array(digest);
      const signature = new Uint8Array(
        await crypto.subtle.sign(
          'Ed25519',
          privateKey,
          input
        )
      );

      if (!privateKey) {
        signature.fill(0);
        throw new Error('Posting key disposed during signing');
      }

      if (signature.byteLength !== 64) {
        throw new Error('Invalid Ed25519 signature');
      }

      return signature;
    },

    dispose(): void {
      privateKey = null;
    }
  });
}
