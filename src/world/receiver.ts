import {
  encodeWorldCredential,
  type WorldCredential,
  type WorldOwnershipBinding,
  type VerifyWorldOwnership
} from './credential';

import {
  verifyWorldLocationFrame
} from './locationFrame';

import {
  createWorldOccupancyRegistry,
  type OccupancyOutcome
} from './occupancyRegistry';

import type {
  WorldDestination
} from './destination';

import {
  MAX_WORLD_PAYLOAD
} from './protocol';

export const MAX_WORLD_IN_FLIGHT = 4;
export const MAX_WORLD_OWNERSHIP_CACHE = 512;
export const WORLD_OWNERSHIP_FRESHNESS = 60_000;
export const WORLD_VERIFICATION_TIMEOUT = 10_000;
export const WORLD_LOOKUP_WINDOW = 10_000;
export const MAX_WORLD_LOOKUPS = 24;

type ReceiverOutcome =
  | OccupancyOutcome
  | 'busy'
  | 'limited'
  | 'cancelled';

interface ReceiverOptions {
  readonly verifyOwnership: VerifyWorldOwnership;
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
  readonly clock?: () => number;

  readonly policy: {
    allows(destination: WorldDestination): boolean;
  };
}

interface CachedOwnership {
  readonly binding: WorldOwnershipBinding;
  readonly validUntil: number;
}

export function createWorldReceiver(
  options: ReceiverOptions
) {
  const sourceClock = options.clock ?? Date.now;

  let lastTime = 0;
  let closed = false;
  let inFlight = 0;

  const lifetime = new AbortController();

  const cache =
    new Map<string, CachedOwnership>();

  const pending = new Set<string>();
  const lookups: number[] = [];

  function clock(): number {
    const now = sourceClock();

    if (
      !Number.isSafeInteger(now) ||
      now <= 0
    ) {
      throw new Error('Invalid World receiver clock');
    }

    lastTime = Math.max(lastTime, now);

    return lastTime;
  }

  const registry =
    createWorldOccupancyRegistry({
      policy: options.policy,
      clock
    });

  function active(): boolean {
    return (
      !closed &&
      !options.signal.aborted &&
      !lifetime.signal.aborted &&
      options.isCurrent() === true
    );
  }

  function requireActive(
    signal: AbortSignal
  ): void {
    signal.throwIfAborted();

    if (!active()) {
      throw new Error('World receiver inactive');
    }
  }

  function prune(now: number): void {
    for (const [id, entry] of cache) {
      if (entry.validUntil <= now) {
        cache.delete(id);
      }
    }

    while (
      lookups.length &&
      lookups[0] <= now - WORLD_LOOKUP_WINDOW
    ) {
      lookups.shift();
    }
  }

  async function ownershipKey(
    credential: WorldCredential,
    now: number
  ): Promise<string> {
    const bytes = encodeWorldCredential(
      credential,
      now
    );

    const digest = new Uint8Array(
      await crypto.subtle.digest(
        'SHA-256',
        new Uint8Array(bytes)
      )
    );

    return Array.from(
      digest,
      b => b.toString(16).padStart(2, '0')
    ).join('');
  }

  async function receive(
    payload: Uint8Array
  ): Promise<ReceiverOutcome> {
    if (!active()) return 'closed';

    if (
      !(payload instanceof Uint8Array) ||
      payload.byteLength === 0 ||
      payload.byteLength > MAX_WORLD_PAYLOAD
    ) {
      return 'invalid';
    }

    if (inFlight >= MAX_WORLD_IN_FLIGHT) {
      return 'busy';
    }

    const snapshot = new Uint8Array(payload);

    const signal = AbortSignal.any([
      options.signal,
      lifetime.signal,
      AbortSignal.timeout(
        WORLD_VERIFICATION_TIMEOUT
      )
    ]);

    let freshness = 0;
    let limited = false;
    let busy = false;

    inFlight++;

    try {
      const frame = await verifyWorldLocationFrame(
        snapshot,

        async (credential, admissionSignal) => {
          requireActive(admissionSignal);

          const id = await ownershipKey(
            credential,
            clock()
          );

          requireActive(admissionSignal);

          const now = clock();

          prune(now);

          const cached = cache.get(id);

          if (cached) {
            freshness = cached.validUntil;

            return cached.binding;
          }

          if (pending.has(id)) {
            busy = true;

            throw new Error(
              'World ownership already pending'
            );
          }

          if (
            lookups.length >= MAX_WORLD_LOOKUPS
          ) {
            limited = true;

            throw new Error(
              'World ownership rate limited'
            );
          }

          pending.add(id);
          lookups.push(now);

          try {
            const verified =
              await options.verifyOwnership(
                credential,
                admissionSignal
              );

            requireActive(admissionSignal);

            const current = clock();

            if (
              current < credential.issuedAt ||
              current >= credential.expiresAt ||
              verified.network !== credential.network ||
              verified.fid !== credential.fid ||
              verified.publicKey !== credential.publicKey ||
              verified.joinId !== credential.joinId ||
              verified.issuedAt !== credential.issuedAt ||
              verified.expiresAt !== credential.expiresAt
            ) {
              throw new Error(
                'World ownership binding mismatch'
              );
            }

            const binding = Object.freeze({
              network: verified.network,
              fid: verified.fid,
              publicKey: verified.publicKey,
              joinId: verified.joinId,
              issuedAt: verified.issuedAt,
              expiresAt: verified.expiresAt
            });

            // Bound freshness from lookup initiation,
            // not completion.
            freshness = Math.min(
              now + WORLD_OWNERSHIP_FRESHNESS,
              credential.expiresAt
            );

            if (freshness <= current) {
              throw new Error(
                'World ownership verification stale'
              );
            }

            prune(current);

            if (
              cache.size >= MAX_WORLD_OWNERSHIP_CACHE
            ) {
              const oldest =
                cache.keys().next().value;

              if (oldest !== undefined) {
                cache.delete(oldest);
              }
            }

            cache.set(id, Object.freeze({
              binding,
              validUntil: freshness
            }));

            return binding;
          } finally {
            pending.delete(id);
          }
        },

        signal,
        clock
      );

      requireActive(signal);

      return registry.apply(
        frame,
        freshness
      );
    } catch {
      if (!active() || signal.aborted) {
        return 'cancelled';
      }

      if (limited) return 'limited';
      if (busy) return 'busy';

      return 'invalid';
    } finally {
      inFlight--;
    }
  }

  function getTravelers(
    destination?: WorldDestination
  ) {
    if (!active()) {
      close();

      return Object.freeze([]);
    }

    return registry.getTravelers(destination);
  }

  function close(): void {
    if (closed) return;

    closed = true;

    lifetime.abort();
    registry.close();

    cache.clear();
    pending.clear();
    lookups.length = 0;

    options.signal.removeEventListener(
      'abort',
      close
    );
  }

  options.signal.addEventListener(
    'abort',
    close,
    { once: true }
  );

  if (!active()) close();

  return Object.freeze({
    receive,
    getTravelers,
    close
  });
}
