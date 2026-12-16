import {
  signPrivateMessageStatement,
  verifyAuthenticatedPrivateMessage
} from './privateMessageStatement';

import {
  privateMessageAssociatedData,
  validatePrivateCiphertext,
  type EncryptedPrivateMessage
} from './privateCipher';

import {
  signPrivateKeyStatement,
  verifyAuthenticatedPrivateKey,
  PRIVATE_KEY_TTL
} from './privateKeyStatement';

import {
  importEncryptionPublicKey
} from './privateKeys';

import {
  verifyAuthenticatedPresence,
  verifyAuthenticatedConversation,
  isVerifiedTavernCredential,
  type VerifiedTavernCredential
} from './credential';

import {
  signPresenceStatement,
  type PresenceKind
} from './presenceStatement';

import {
  PRESENCE_TTL,
  CONVERSATION_TTL
} from './protocol';

import {
  signConversationStatement,
  validateConversationText
} from './conversationStatement';

export interface TavernAuthorization {
  readonly credential: VerifiedTavernCredential;

  copyCredentialBytes(): Uint8Array;

  signPresence(kind: PresenceKind): Promise<Uint8Array>;

  signConversation(text: string): Promise<Uint8Array>;

  signPrivateKey(
    encryptionPublicKey: string
  ): Promise<Uint8Array>;

  signPrivateMessage(
    message: EncryptedPrivateMessage
  ): Promise<Uint8Array>;

  isActive(): boolean;

  dispose(): void;
}

interface AuthorizationContext {
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
  readonly clock: () => number;
}

export function createTavernAuthorization(
  credential: VerifiedTavernCredential,
  privateKey: CryptoKey,
  credentialBytes: Uint8Array,
  context: AuthorizationContext
): TavernAuthorization {
  const { signal, isCurrent, clock } = context;

  signal.throwIfAborted();

  const now = clock();

  if (
    !Number.isSafeInteger(now) ||
    now < credential.issuedAt ||
    now >= credential.expiresAt ||
    isCurrent() !== true ||
    !isVerifiedTavernCredential(credential) ||
    privateKey.extractable ||
    privateKey.type !== 'private'
  ) {
    throw new Error('Invalid Tavern authorization context');
  }

  const bytes = new Uint8Array(credentialBytes);

  const lifetime = new AbortController();

  const expiration = AbortSignal.timeout(
    credential.expiresAt - now
  );

  let key: CryptoKey | null = privateKey;
  let sequence = 0;
  let conversationSequence = 0;
  let highestPrivateSequence = -1;
  let disposed = false;
  let signing = false;
  let announcedEncryptionKey: string | null = null;

  function dispose(): void {
    if (disposed) return;

    disposed = true;
    key = null;
    announcedEncryptionKey = null;

    bytes.fill(0);

    lifetime.abort();

    signal.removeEventListener('abort', dispose);
    expiration.removeEventListener('abort', dispose);
  }

  signal.addEventListener('abort', dispose, {
    once: true
  });

  expiration.addEventListener('abort', dispose, {
    once: true
  });

  function requireCurrent(): number {
    if (disposed) {
      throw new Error('Tavern authorization disposed');
    }

    const now = clock();

    if (
      signal.aborted ||
      expiration.aborted ||
      !Number.isSafeInteger(now) ||
      now < credential.issuedAt ||
      now >= credential.expiresAt ||
      isCurrent() !== true
    ) {
      dispose();

      throw new Error(
        'Tavern authorization expired or changed'
      );
    }

    return now;
  }

  function copyCredentialBytes(): Uint8Array {
    requireCurrent();

    return new Uint8Array(bytes);
  }

  function isActive(): boolean {
    try {
      requireCurrent();
      return true;
    } catch {
      dispose();
      return false;
    }
  }

  async function signPresence(
    kind: PresenceKind
  ): Promise<Uint8Array> {
    const issuedAt = requireCurrent();

    if (
      signing ||
      !key ||
      !Number.isSafeInteger(sequence)
    ) {
      throw new Error('Tavern signing unavailable');
    }

    if (
      (
        kind !== 'join' &&
        kind !== 'heartbeat' &&
        kind !== 'leave'
      ) ||
      (kind === 'join' && sequence !== 0) ||
      (kind !== 'join' && sequence === 0)
    ) {
      throw new Error('Invalid Tavern presence transition');
    }

    signing = true;

    try {
      const payload = await signPresenceStatement({
        network: credential.network,
        fid: credential.fid,
        publicKey: credential.publicKey,
        credentialDigest:
          credential.credentialDigest,
        joinId: credential.joinId,
        sequence,
        issuedAt,
        expiresAt: Math.min(
          issuedAt + PRESENCE_TTL,
          credential.expiresAt
        ),
        kind
      }, key, issuedAt);

      requireCurrent();

      // Independently validate the generated signature
      // against the authorization credential.
      await verifyAuthenticatedPresence(
        payload,
        credential,
        lifetime.signal,
        clock
      );

      requireCurrent();

      sequence++;

      if (kind === 'leave') {
        dispose();
      }

      return payload;
    } catch (error) {
      dispose();
      throw error;
    } finally {
      signing = false;
    }
  }

  async function signConversation(
    text: string
  ): Promise<Uint8Array> {
    const issuedAt = requireCurrent();

    validateConversationText(text);

    if (
      signing ||
      !key ||
      sequence === 0 ||
      !Number.isSafeInteger(conversationSequence)
    ) {
      throw new Error('Tavern conversation signing unavailable');
    }

    signing = true;

    try {
      const payload = await signConversationStatement({
        network: credential.network,
        fid: credential.fid,
        publicKey: credential.publicKey,
        credentialDigest: credential.credentialDigest,
        joinId: credential.joinId,
        sequence: conversationSequence,
        issuedAt,
        expiresAt: Math.min(
          issuedAt + CONVERSATION_TTL,
          credential.expiresAt
        ),
        text
      }, key, issuedAt);

      requireCurrent();

      await verifyAuthenticatedConversation(
        payload,
        credential,
        lifetime.signal,
        clock
      );

      requireCurrent();

      conversationSequence++;

      return payload;
    } catch (error) {
      dispose();
      throw error;
    } finally {
      signing = false;
    }
  }

  async function signPrivateKey(
    encryptionPublicKey: string
  ): Promise<Uint8Array> {
    requireCurrent();

    await importEncryptionPublicKey(
      encryptionPublicKey
    );

    const issuedAt = requireCurrent();

    if (
      signing ||
      !key ||
      sequence === 0 ||
      encryptionPublicKey === credential.publicKey ||
      (
        announcedEncryptionKey !== null &&
        announcedEncryptionKey !== encryptionPublicKey
      )
    ) {
      throw new Error('Private key announcement unavailable');
    }

    signing = true;

    try {
      const payload = await signPrivateKeyStatement({
        network: credential.network,
        fid: credential.fid,
        publicKey: credential.publicKey,
        credentialDigest: credential.credentialDigest,
        joinId: credential.joinId,
        encryptionPublicKey,
        issuedAt,
        expiresAt: Math.min(
          issuedAt + PRIVATE_KEY_TTL,
          credential.expiresAt
        )
      }, key, issuedAt);

      requireCurrent();

      await verifyAuthenticatedPrivateKey(
        payload,
        credential,
        lifetime.signal,
        clock
      );

      requireCurrent();

      announcedEncryptionKey = encryptionPublicKey;

      return payload;
    } catch (error) {
      dispose();
      throw error;
    } finally {
      signing = false;
    }
  }

  async function signPrivateMessage(
    message: EncryptedPrivateMessage
  ): Promise<Uint8Array> {
    const now = requireCurrent();

    const stable = Object.freeze({
      sender: Object.freeze({
        ...message.sender
      }),
      recipient: Object.freeze({
        ...message.recipient
      }),
      sequence: message.sequence,
      issuedAt: message.issuedAt,
      expiresAt: message.expiresAt,
      ciphertext: message.ciphertext,
      publicKey: credential.publicKey
    });

    privateMessageAssociatedData(stable, now);
    validatePrivateCiphertext(stable.ciphertext);

    if (
      signing ||
      !key ||
      sequence === 0 ||
      announcedEncryptionKey === null ||
      stable.sender.network !== credential.network ||
      stable.sender.fid !== credential.fid ||
      stable.sender.joinId !== credential.joinId ||
      stable.sender.credentialDigest !==
        credential.credentialDigest ||
      stable.sender.encryptionPublicKey !==
        announcedEncryptionKey ||
      stable.issuedAt < credential.issuedAt ||
      stable.expiresAt > credential.expiresAt ||
      stable.sequence <= highestPrivateSequence
    ) {
      throw new Error('Private message signing unavailable');
    }

    highestPrivateSequence = stable.sequence;
    signing = true;

    try {
      const payload =
        await signPrivateMessageStatement(
          stable,
          key,
          now
        );

      requireCurrent();

      await verifyAuthenticatedPrivateMessage(
        payload,
        credential,
        lifetime.signal,
        clock
      );

      requireCurrent();

      return payload;
    } catch (error) {
      dispose();
      throw error;
    } finally {
      signing = false;
    }
  }

  return Object.freeze({
    credential,
    copyCredentialBytes,
    signPresence,
    signConversation,
    signPrivateKey,
    signPrivateMessage,
    isActive,
    dispose
  });
}
