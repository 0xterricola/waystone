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

      return registry.apply(frame, freshness);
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
  }

  return Object.freeze({
    receive,
    getPlayers: registry.getPlayers,
    getMessages: conversations.getMessages,
    close
  });
}
