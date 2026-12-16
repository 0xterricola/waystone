import { sameBinding } from './privateKeys';

import {
  identityId
} from '../auth/identity';

import {
  isAuthenticatedPrivateMessage,
  type AuthenticatedPrivateMessage
} from './privateMessageStatement';

import {
  privateMessageAssociatedData,
  type createPrivateCipher
} from './privateCipher';

import type {
  PrivateSessionBinding
} from './privateKeys';

import {
  validateConversationText
} from './conversationStatement';

export const MAX_PRIVATE_HISTORY = 100;
export const MAX_PRIVATE_INBOX_SESSIONS = 512;
export const PRIVATE_REPLAY_WINDOW = 64;

export type PrivateInboxOutcome =
  | 'accepted'
  | 'replay'
  | 'expired'
  | 'binding-mismatch'
  | 'capacity'
  | 'busy'
  | 'invalid'
  | 'closed';

export interface PrivateHistoryMessage {
  readonly id: string;
  readonly sender: PrivateSessionBinding;
  readonly recipient: PrivateSessionBinding;
  readonly sequence: number;
  readonly issuedAt: number;
  readonly text: string;
}

interface ReplayRecord {
  readonly digest: string;
  readonly encryptionPublicKey: string;
  readonly expiresAt: number;
  highest: number;
  readonly seen: Set<number>;
}

type Cipher = ReturnType<typeof createPrivateCipher>;


export function createPrivateInbox(
  options: {
    readonly own: PrivateSessionBinding;
    readonly cipher: Pick<Cipher, 'decrypt'>;
    readonly signal: AbortSignal;
    readonly isCurrent: () => boolean;

    // Must consult the authenticated peer-key registry
    // and exact active presence session.
    readonly isPeerActive: (
      peer: PrivateSessionBinding
    ) => boolean;

    readonly clock?: () => number;
    readonly maxHistory?: number;
    readonly maxSessions?: number;
  }
) {
  const own = Object.freeze({
    ...options.own
  });

  identityId(own);

  const clock = options.clock ?? Date.now;

  const maxHistory =
    options.maxHistory ?? MAX_PRIVATE_HISTORY;

  const maxSessions =
    options.maxSessions ?? MAX_PRIVATE_INBOX_SESSIONS;

  if (
    !Number.isSafeInteger(maxHistory) ||
    maxHistory < 1 ||
    maxHistory > MAX_PRIVATE_HISTORY ||
    !Number.isSafeInteger(maxSessions) ||
    maxSessions < 1 ||
    maxSessions > MAX_PRIVATE_INBOX_SESSIONS
  ) {
    throw new Error('Invalid private inbox capacity');
  }

  const records = new Map<string, ReplayRecord>();
  const history: PrivateHistoryMessage[] = [];

  let closed = false;
  let decrypting = false;
  let observedTime = 0;

  function now(): number {
    const value = clock();

    if (
      !Number.isSafeInteger(value) ||
      value <= 0
    ) {
      throw new Error('Invalid private inbox clock');
    }

    observedTime = Math.max(observedTime, value);

    return observedTime;
  }

  function current(): boolean {
    return (
      !closed &&
      !options.signal.aborted &&
      options.isCurrent() === true
    );
  }

  function prune(time: number): void {
    for (const [id, record] of records) {
      if (record.expiresAt <= time) {
        records.delete(id);
      }
    }
  }

  async function receive(
    frame: AuthenticatedPrivateMessage,
    ownershipValidUntil: number,
    admissionSignal?: AbortSignal
  ): Promise<PrivateInboxOutcome> {
    if (!current()) return 'closed';

    if (admissionSignal?.aborted) return 'expired';

    if (!isAuthenticatedPrivateMessage(frame)) {
      return 'binding-mismatch';
    }

    const { credential, statement } = frame;

    if (!sameBinding(statement.recipient, own)) {
      return 'binding-mismatch';
    }

    if (
      !options.isPeerActive(statement.sender)
    ) {
      return 'binding-mismatch';
    }

    const time = now();

    if (
      !Number.isSafeInteger(ownershipValidUntil) ||
      ownershipValidUntil <= time ||
      credential.expiresAt <= time ||
      statement.expiresAt <= time
    ) return 'expired';

    prune(time);

    const session =
      `${identityId(statement.sender)}:${statement.sender.joinId}`;

    const previous = records.get(session);

    if (previous) {
      if (
        previous.digest !== credential.credentialDigest ||
        previous.encryptionPublicKey !==
          statement.sender.encryptionPublicKey ||
        previous.expiresAt !== credential.expiresAt
      ) return 'binding-mismatch';

      if (
        previous.seen.has(statement.sequence) ||
        statement.sequence <=
          previous.highest - PRIVATE_REPLAY_WINDOW
      ) return 'replay';
    } else if (records.size >= maxSessions) {
      return 'capacity';
    }

    // Serialize decryption and replay-state commits.
    // Never queue unbounded remote input.
    if (decrypting) return 'busy';

    decrypting = true;

    try {
      privateMessageAssociatedData(statement, time);

      const text = await options.cipher.decrypt(
        statement
      );

      if (!current()) return 'closed';

    if (admissionSignal?.aborted) return 'expired';

      const completedAt = now();

      if (
        ownershipValidUntil <= completedAt ||
        credential.expiresAt <= completedAt ||
        statement.expiresAt <= completedAt
      ) return 'expired';

      if (
        !options.isPeerActive(statement.sender)
      ) return 'binding-mismatch';

      validateConversationText(text);

      const record: ReplayRecord = previous ?? {
        digest: credential.credentialDigest,
        encryptionPublicKey:
          statement.sender.encryptionPublicKey,
        expiresAt: credential.expiresAt,
        highest: -1,
        seen: new Set<number>()
      };

      record.highest = Math.max(
        record.highest,
        statement.sequence
      );

      record.seen.add(statement.sequence);

      for (const sequence of record.seen) {
        if (
          sequence <=
          record.highest - PRIVATE_REPLAY_WINDOW
        ) {
          record.seen.delete(sequence);
        }
      }

      records.set(session, record);

      history.push(Object.freeze({
        id: `${session}:${statement.sequence}`,
        sender: statement.sender,
        recipient: statement.recipient,
        sequence: statement.sequence,
        issuedAt: statement.issuedAt,
        text
      }));

      if (history.length > maxHistory) {
        history.shift();
      }

      return 'accepted';
    } catch {
      return current() ? 'invalid' : 'closed';
    } finally {
      decrypting = false;
    }
  }

  function getMessages():
    readonly PrivateHistoryMessage[] {
    return Object.freeze(
      current() ? [...history] : []
    );
  }

  function close(): void {
    if (closed) return;

    closed = true;
    records.clear();
    history.length = 0;

    options.signal.removeEventListener(
      'abort',
      close
    );
  }

  options.signal.throwIfAborted();

  options.signal.addEventListener(
    'abort',
    close,
    { once: true }
  );

  return Object.freeze({
    receive,
    getMessages,
    close
  });
}
