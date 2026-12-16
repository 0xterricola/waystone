import {
  identityId,
  type IdentityNetwork
} from '../auth/identity';

import {
  isAuthenticatedConversationFrame,
  type AuthenticatedConversationFrame
} from './conversationFrame';

export const MAX_CONVERSATION_HISTORY = 100;
export const MAX_CONVERSATION_SESSIONS = 512;
export const CONVERSATION_REPLAY_WINDOW = 64;

export interface TavernConversationMessage {
  readonly id: string;
  readonly network: IdentityNetwork;
  readonly fid: string;
  readonly identity: string;
  readonly joinId: string;
  readonly sequence: number;
  readonly issuedAt: number;
  readonly text: string;
}

export type ConversationOutcome =
  | 'accepted'
  | 'replay'
  | 'expired'
  | 'binding-mismatch'
  | 'capacity'
  | 'closed';

interface SessionRecord {
  readonly digest: string;
  readonly expiresAt: number;
  highest: number;
  seen: Set<number>;
}

export function createTavernConversationRegistry(
  options: {
    readonly clock?: () => number;
    readonly maxHistory?: number;
    readonly maxSessions?: number;
  } = {}
) {
  const clock = options.clock ?? Date.now;

  const maxHistory =
    options.maxHistory ?? MAX_CONVERSATION_HISTORY;

  const maxSessions =
    options.maxSessions ?? MAX_CONVERSATION_SESSIONS;

  if (
    !Number.isSafeInteger(maxHistory) ||
    maxHistory < 1 ||
    maxHistory > MAX_CONVERSATION_HISTORY ||
    !Number.isSafeInteger(maxSessions) ||
    maxSessions < 1 ||
    maxSessions > MAX_CONVERSATION_SESSIONS
  ) {
    throw new Error('Invalid conversation registry capacity');
  }

  const sessions = new Map<string, SessionRecord>();
  const history: TavernConversationMessage[] = [];

  let observedTime = 0;
  let closed = false;

  function currentTime(): number {
    const now = clock();

    if (!Number.isSafeInteger(now) || now <= 0) {
      throw new Error('Invalid conversation registry clock');
    }

    observedTime = Math.max(observedTime, now);
    return observedTime;
  }

  function prune(now: number): void {
    for (const [key, session] of sessions) {
      if (session.expiresAt <= now) {
        sessions.delete(key);
      }
    }
  }

  function apply(
    frame: AuthenticatedConversationFrame,
    ownershipValidUntil = frame.credential.expiresAt
  ): ConversationOutcome {
    if (closed) return 'closed';

    if (!isAuthenticatedConversationFrame(frame)) {
      return 'binding-mismatch';
    }

    const now = currentTime();
    prune(now);

    const { credential, statement } = frame;

    if (
      !Number.isSafeInteger(ownershipValidUntil) ||
      ownershipValidUntil <= now ||
      credential.expiresAt <= now ||
      statement.expiresAt <= now
    ) {
      return 'expired';
    }

    const identity = identityId({
      network: statement.network,
      fid: statement.fid
    });

    const key = `${identity}:${statement.joinId}`;

    let session = sessions.get(key);

    if (session) {
      if (
        session.digest !== credential.credentialDigest ||
        session.expiresAt !== credential.expiresAt
      ) {
        return 'binding-mismatch';
      }

      if (
        session.seen.has(statement.sequence) ||
        statement.sequence <=
          session.highest - CONVERSATION_REPLAY_WINDOW
      ) {
        return 'replay';
      }
    } else {
      if (sessions.size >= maxSessions) {
        return 'capacity';
      }

      session = {
        digest: credential.credentialDigest,
        expiresAt: credential.expiresAt,
        highest: statement.sequence,
        seen: new Set()
      };

      sessions.set(key, session);
    }

    session.highest = Math.max(
      session.highest,
      statement.sequence
    );

    session.seen.add(statement.sequence);

    for (const sequence of session.seen) {
      if (
        sequence <=
          session.highest - CONVERSATION_REPLAY_WINDOW
      ) {
        session.seen.delete(sequence);
      }
    }

    history.push(Object.freeze({
      id: `${key}:${statement.sequence}`,
      network: statement.network,
      fid: statement.fid,
      identity,
      joinId: statement.joinId,
      sequence: statement.sequence,
      issuedAt: statement.issuedAt,
      text: statement.text
    }));

    if (history.length > maxHistory) {
      history.shift();
    }

    return 'accepted';
  }

  function getMessages(): readonly TavernConversationMessage[] {
    if (closed) return Object.freeze([]);

    prune(currentTime());

    return Object.freeze([...history]);
  }

  function close(): void {
    closed = true;
    sessions.clear();
    history.length = 0;
  }

  return Object.freeze({
    apply,
    getMessages,
    close
  });
}
