import {
  privateKeyTranscript,
  type PrivateSessionBinding,
  type createPrivateSessionKeys
} from './privateKeys';

import {
  validateConversationText
} from './conversationStatement';

import {
  PRESENCE_CLOCK_SKEW,
  MAX_CONVERSATION_TEXT_BYTES
} from './protocol';

export const PRIVATE_MESSAGE_DOMAIN =
  'waystone:tavern:private:message';

export const PRIVATE_MESSAGE_VERSION = 1;
export const PRIVATE_MESSAGE_TTL = 60_000;

// Bound total encryption operations per visit.
export const MAX_PRIVATE_MESSAGE_SEQUENCE = 65535;

export const MAX_PRIVATE_CIPHERTEXT_BYTES =
  MAX_CONVERSATION_TEXT_BYTES + 16;

type SessionKeys = Awaited<
  ReturnType<typeof createPrivateSessionKeys>
>;

export interface PrivateMessageHeader {
  readonly sender: PrivateSessionBinding;
  readonly recipient: PrivateSessionBinding;
  readonly sequence: number;
  readonly issuedAt: number;
  readonly expiresAt: number;
}

export interface EncryptedPrivateMessage
  extends PrivateMessageHeader {
  readonly ciphertext: string;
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

export function privateMessageAssociatedData(
  header: PrivateMessageHeader,
  now = Date.now()
) {
  if (
    !Number.isSafeInteger(now) ||
    now <= 0 ||
    !Number.isSafeInteger(header.sequence) ||
    header.sequence < 0 ||
    header.sequence > MAX_PRIVATE_MESSAGE_SEQUENCE ||
    !Number.isSafeInteger(header.issuedAt) ||
    !Number.isSafeInteger(header.expiresAt) ||
    header.issuedAt <= 0 ||
    header.issuedAt > now + PRESENCE_CLOCK_SKEW ||
    header.expiresAt <= now ||
    header.expiresAt <= header.issuedAt ||
    header.expiresAt - header.issuedAt >
      PRIVATE_MESSAGE_TTL
  ) {
    throw new Error('Invalid private message header');
  }

  const transcript = privateKeyTranscript(
    header.sender,
    header.recipient
  );

  return encoder.encode(JSON.stringify([
    PRIVATE_MESSAGE_DOMAIN,
    PRIVATE_MESSAGE_VERSION,
    transcript,
    header.sequence,
    header.issuedAt,
    header.expiresAt
  ]));
}

function nonce(sequence: number) {
  const result = new Uint8Array(12);

  new DataView(result.buffer).setBigUint64(
    4,
    BigInt(sequence),
    false
  );

  return result;
}

export function validatePrivateCiphertext(
  value: unknown
): asserts value is string {
  if (
    typeof value !== 'string' ||
    value.length < 34 ||
    value.length > MAX_PRIVATE_CIPHERTEXT_BYTES * 2 ||
    value.length % 2 !== 0 ||
    !/^[0-9a-f]+$/.test(value)
  ) {
    throw new Error('Invalid private ciphertext');
  }
}

function snapshot(
  header: PrivateMessageHeader
): PrivateMessageHeader {
  return Object.freeze({
    sender: Object.freeze({
      network: header.sender.network,
      fid: header.sender.fid,
      joinId: header.sender.joinId,
      credentialDigest: header.sender.credentialDigest,
      encryptionPublicKey: header.sender.encryptionPublicKey
    }),

    recipient: Object.freeze({
      network: header.recipient.network,
      fid: header.recipient.fid,
      joinId: header.recipient.joinId,
      credentialDigest: header.recipient.credentialDigest,
      encryptionPublicKey: header.recipient.encryptionPublicKey
    }),

    sequence: header.sequence,
    issuedAt: header.issuedAt,
    expiresAt: header.expiresAt
  });
}

/**
 * One cipher owner per ephemeral encryption keypair.
 *
 * Callers must authenticate both session bindings
 * before invoking this primitive.
 */
const claimedKeys = new WeakSet<SessionKeys>();

export function createPrivateCipher(
  keys: SessionKeys,
  signal: AbortSignal,
  clock: () => number = Date.now
) {
  signal.throwIfAborted();

  if (!keys.isActive() || claimedKeys.has(keys)) {
    throw new Error('Private cipher keys unavailable');
  }

  claimedKeys.add(keys);

  let closed = false;
  let highestReserved = -1;

  function requireActive(): void {
    signal.throwIfAborted();

    if (closed || !keys.isActive()) {
      throw new Error('Private cipher unavailable');
    }
  }

  async function encrypt(
    header: PrivateMessageHeader,
    text: string
  ): Promise<EncryptedPrivateMessage> {
    requireActive();

    validateConversationText(text);

    const stable = snapshot(header);
    const aad = privateMessageAssociatedData(
      stable, clock()
    );

    if (
      stable.sender.encryptionPublicKey !==
        keys.publicKey ||
      stable.sequence <= highestReserved
    ) {
      throw new Error(
        'Invalid sender or reused encryption sequence'
      );
    }

    // Reserve synchronously before any await.
    // Never roll back after an encryption failure.
    highestReserved = stable.sequence;

    const plaintext = encoder.encode(text);

    try {
      const key = await keys.derive(
        stable.sender,
        stable.recipient,
        'send'
      );

      requireActive();

      privateMessageAssociatedData(stable, clock());

      const ciphertext = new Uint8Array(
        await crypto.subtle.encrypt(
          {
            name: 'AES-GCM',
            iv: nonce(stable.sequence),
            additionalData: aad,
            tagLength: 128
          },
          key,
          plaintext
        )
      );

      requireActive();

      privateMessageAssociatedData(stable, clock());

      const encoded = hex(ciphertext);

      validatePrivateCiphertext(encoded);

      return Object.freeze({
        ...stable,
        ciphertext: encoded
      });
    } finally {
      plaintext.fill(0);
    }
  }

  async function decrypt(
    message: EncryptedPrivateMessage
  ): Promise<string> {
    requireActive();

    const stable = snapshot(message);
    const ciphertext = message.ciphertext;

    validatePrivateCiphertext(ciphertext);

    const aad = privateMessageAssociatedData(
      stable, clock()
    );

    if (
      stable.recipient.encryptionPublicKey !==
        keys.publicKey
    ) {
      throw new Error('Private recipient mismatch');
    }

    const key = await keys.derive(
      stable.recipient,
      stable.sender,
      'receive'
    );

    requireActive();

    const plaintext = new Uint8Array(
      await crypto.subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: nonce(stable.sequence),
          additionalData: aad,
          tagLength: 128
        },
        key,
        unhex(ciphertext)
      )
    );

    try {
      requireActive();

      privateMessageAssociatedData(stable, clock());

      const text = new TextDecoder('utf-8', {
        fatal: true,
        ignoreBOM: true
      }).decode(plaintext);

      validateConversationText(text);

      return text;
    } finally {
      plaintext.fill(0);
    }
  }

  function close(): void {
    closed = true;
    keys.dispose();
  }

  return Object.freeze({
    encrypt,
    decrypt,
    close
  });
}
