import {
  verifyTavernPrivateKeyFrame,
  PRIVATE_KEY_FRAME_DOMAIN
} from './privateKeyFrame';

import {
  verifyTavernPrivateMessageFrame,
  PRIVATE_MESSAGE_FRAME_DOMAIN
} from './privateMessageFrame';

import {
  createPrivateKeyRegistry
} from './privateKeyRegistry';

import {
  createPrivateInbox
} from './privateInbox';

import {
  sameBinding,
  type PrivateSessionBinding
} from './privateKeys';

import {
  verifyTavernConversationFrame,
  CONVERSATION_FRAME_DOMAIN
} from './conversationFrame';

import {
  createTavernConversationRegistry
} from './conversationRegistry';

import { MAX_TAVERN_PAYLOAD } from './transport';

import {
  encodeTavernCredential,
  type TavernCredential,
  type OwnershipBinding,
  type VerifyOwnership
} from './credential';

import {
  createHypersnapTavernVerifier
} from './hypersnapCredential';

import {
  createFarcasterTavernVerifier
} from './farcasterCredential';

import {
  verifyTavernPresenceFrame
} from './presenceFrame';

import {
  createTavernPlayerRegistry,
  type RegistryOutcome
} from './playerRegistry';

export const MAX_IN_FLIGHT = 4;
export const OWNERSHIP_FRESHNESS = 60_000;
export const MAX_CACHED_CREDENTIALS = 512;
export const MAX_LOOKUPS_PER_WINDOW = 24;
export const LOOKUP_WINDOW = 10_000;

type ReceiveOutcome =
  | RegistryOutcome
  | 'busy'
  | 'rate-limited'
  | 'invalid';

interface ReceiverOptions {
  readonly clock?: () => number;
  readonly hypersnap?: VerifyOwnership;
  readonly farcaster?: VerifyOwnership;
  readonly maxInFlight?: number;

  readonly privateSession?: {
    readonly own: PrivateSessionBinding;

    readonly cipher: Parameters<
      typeof createPrivateInbox
    >[0]['cipher'];

    readonly isCurrent: () => boolean;
  };
}

interface CacheEntry {
  readonly binding: OwnershipBinding;
  readonly validUntil: number;
}

class AdmissionError extends Error {
  constructor(
    readonly outcome: 'busy' | 'rate-limited'
  ) {
    super(outcome);
  }
}

export function createTavernReceiver(
  options: ReceiverOptions = {}
) {
  const sourceClock = options.clock ?? Date.now;
  const maxInFlight = options.maxInFlight ?? MAX_IN_FLIGHT;

  if (
    !Number.isSafeInteger(maxInFlight) ||
    maxInFlight < 1 ||
    maxInFlight > MAX_IN_FLIGHT
  ) {
    throw new Error('Invalid receiver concurrency');
  }

  let observedTime = 0;

  function clock(): number {
    const now = sourceClock();

    if (!Number.isSafeInteger(now) || now <= 0) {
      throw new Error('Invalid receiver clock');
    }

    observedTime = Math.max(observedTime, now);
    return observedTime;
  }

  const hypersnap = options.hypersnap ??
    createHypersnapTavernVerifier(undefined, clock);

  const farcaster = options.farcaster ??
    createFarcasterTavernVerifier(undefined, clock);

  const registry = createTavernPlayerRegistry({ clock });
  const conversations =
    createTavernConversationRegistry({ clock });

  const lifetime = new AbortController();
  const peerKeys = createPrivateKeyRegistry({
    clock
  });

  const privateSession = options.privateSession;

  const own = privateSession
    ? Object.freeze({...privateSession.own})
    : null;

  function getPrivatePeers() {
    if (
      !privateSession ||
      !own ||
      lifetime.signal.aborted ||
      privateSession.isCurrent() !== true
    ) return Object.freeze([]);

    return Object.freeze(
      peerKeys.getPeers().filter(peer =>
        !sameBinding(peer, own) &&
        registry.isSessionActive(peer)
      )
    );
  }

  function isPrivatePeerActive(
    binding: PrivateSessionBinding
  ): boolean {
    return getPrivatePeers().some(peer =>
      sameBinding(peer, binding)
    );
  }

  const privateInbox =
    privateSession && own
      ? createPrivateInbox({
          own,
          cipher: privateSession.cipher,
          signal: lifetime.signal,
          clock,
          isCurrent: privateSession.isCurrent,
          isPeerActive: isPrivatePeerActive
        })
      : null;

  const cache = new Map<string, CacheEntry>();
  const pending = new Set<string>();
  const requests: number[] = [];

  let closed = false;
  let inFlight = 0;

  function pruneCache(now: number): void {
    for (const [key, entry] of cache) {
      if (entry.validUntil <= now) cache.delete(key);
    }
  }

  async function resolveOwnership(
    credential: TavernCredential,
    signal: AbortSignal
  ): Promise<CacheEntry> {
    signal.throwIfAborted();

    const bytes = encodeTavernCredential(
      credential, clock()
    );

    const digest = new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        new Uint8Array(bytes)
      )
    );

    const key = Array.from(
      digest,
      byte => byte.toString(16).padStart(2, '0')
    ).join('');

    signal.throwIfAborted();

    const now = clock();

    pruneCache(now);

    const cached = cache.get(key);

    if (cached) return cached;

    if (pending.has(key)) {
      throw new AdmissionError('busy');
    }

    while (
      requests.length &&
      requests[0] <= now - LOOKUP_WINDOW
    ) {
      requests.shift();
    }

    if (requests.length >= MAX_LOOKUPS_PER_WINDOW) {
      throw new AdmissionError('rate-limited');
    }

    requests.push(now);
    pending.add(key);

    try {
      const verifier = credential.network === 'hypersnap'
        ? hypersnap
        : farcaster;

      const result = await verifier(credential, signal);

      signal.throwIfAborted();

      if (
        result.network !== credential.network ||
        result.fid !== credential.fid ||
        result.publicKey !== credential.publicKey ||
        result.joinId !== credential.joinId ||
        result.issuedAt !== credential.issuedAt ||
        result.expiresAt !== credential.expiresAt
      ) {
        throw new Error('Ownership binding mismatch');
      }

      const validUntil = Math.min(
        now + OWNERSHIP_FRESHNESS,
        credential.expiresAt
      );

      if (clock() >= validUntil) {
        throw new Error('Ownership verification expired');
      }

      const entry = Object.freeze({
        validUntil,
        binding: Object.freeze({
          network: result.network,
          fid: result.fid,
          publicKey: result.publicKey,
          joinId: result.joinId,
          issuedAt: result.issuedAt,
          expiresAt: result.expiresAt
        })
      });

      pruneCache(clock());

      if (cache.size >= MAX_CACHED_CREDENTIALS) {
        const oldest = cache.keys().next();

        if (!oldest.done) cache.delete(oldest.value);
      }

      cache.set(key, entry);

      return entry;
    } finally {
      pending.delete(key);
    }
  }

  async function receive(
    payload: Uint8Array
  ): Promise<ReceiveOutcome> {
    if (closed) return 'closed';
    if (inFlight >= maxInFlight) return 'busy';

    inFlight++;

    const signal = AbortSignal.any([
      lifetime.signal,
      AbortSignal.timeout(10_000)
    ]);

    let freshness = 0;

    try {
      if (
        !(payload instanceof Uint8Array) ||
        payload.byteLength === 0 ||
        payload.byteLength > MAX_TAVERN_PAYLOAD
      ) {
        return 'invalid';
      }

      const snapshot = new Uint8Array(payload);

      const envelope: unknown = JSON.parse(
        new TextDecoder('utf-8', {
          fatal: true,
          ignoreBOM: true
        }).decode(snapshot)
      );

      const verify: VerifyOwnership =
        async (credential, signal) => {
          const entry = await resolveOwnership(
            credential, signal
          );

          freshness = entry.validUntil;
          return entry.binding;
        };

      if (
        Array.isArray(envelope) &&
        envelope[0] === PRIVATE_KEY_FRAME_DOMAIN
      ) {
        if (
          !privateSession ||
          privateSession.isCurrent() !== true
        ) return 'invalid';

        const frame =
          await verifyTavernPrivateKeyFrame(
            snapshot,
            verify,
            signal,
            clock
          );

        signal.throwIfAborted();

        if (
          privateSession.isCurrent() !== true
        ) return 'closed';

        if (clock() >= freshness) return 'expired';

        // Presence is authoritative, including
        // departures and exact credential binding.
        if (
          !registry.isSessionActive(frame.statement)
        ) return 'binding-mismatch';

        return peerKeys.apply(frame, freshness);
      }

      if (
        Array.isArray(envelope) &&
        envelope[0] === PRIVATE_MESSAGE_FRAME_DOMAIN
      ) {
        if (
          !privateInbox ||
          !own ||
          !privateSession ||
          privateSession.isCurrent() !== true
        ) return 'invalid';

        // Cheap routing prefilter. These fields
        // remain untrusted until verified below.
        const statement = envelope[3];

        if (
          !Array.isArray(statement) ||
          !Array.isArray(statement[5]) ||
          statement[5].length !== 5
        ) return 'invalid';

        const recipient = statement[5];

        if (
          recipient[0] !== own.network ||
          recipient[1] !== own.fid ||
          recipient[2] !== own.joinId ||
          recipient[3] !== own.credentialDigest ||
          recipient[4] !== own.encryptionPublicKey
        ) return 'binding-mismatch';

        const frame =
          await verifyTavernPrivateMessageFrame(
            snapshot,
            verify,
            signal,
            clock,
            own
          );

        signal.throwIfAborted();

        if (clock() >= freshness) return 'expired';

        return await privateInbox.receive(
          frame,
          Math.min(
            freshness,
            clock() + 10000
          ),
          signal
        );
      }

      if (
        Array.isArray(envelope) &&
        envelope[0] === CONVERSATION_FRAME_DOMAIN
      ) {
        const frame = await verifyTavernConversationFrame(
          snapshot,
          verify,
          signal,
          clock
        );

        signal.throwIfAborted();

        if (clock() >= freshness) return 'expired';

        return conversations.apply(frame, freshness);
      }

      const frame = await verifyTavernPresenceFrame(
        snapshot,
        verify,
        signal,
        clock
      );

      signal.throwIfAborted();

      if (clock() >= freshness) return 'expired';

      const outcome = registry.apply(
        frame, freshness
      );

      if (
        outcome === 'accepted' &&
        frame.statement.kind === 'leave'
      ) {
        peerKeys.depart(frame.credential);
      }

      return outcome;
    } catch (error) {
      if (closed) return 'closed';

      return error instanceof AdmissionError
        ? error.outcome
        : 'invalid';
    } finally {
      inFlight--;
    }
  }

  function close(): void {
    if (closed) return;

    closed = true;
    lifetime.abort();
    cache.clear();
    pending.clear();
    requests.length = 0;
    registry.close();
    conversations.close();
    peerKeys.close();
    privateInbox?.close();
  }

  return Object.freeze({
    receive,
    getPlayers: registry.getPlayers,
    getMessages: conversations.getMessages,
    getPrivatePeers,
    isPrivatePeerActive,
    getPrivateMessages: () =>
      privateInbox?.getMessages() ??
        Object.freeze([]),
    close
  });
}
