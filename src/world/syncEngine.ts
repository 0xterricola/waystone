import {
  acquireTransportOwnership,
  releaseTransportOwnership
} from '../network/transportOwnership';

import type {
  WorldAuthorization
} from './authorization';

import type {
  VerifyWorldOwnership
} from './credential';

import {
  createWorldReceiver
} from './receiver';

import {
  encodeDestination,
  decodeDestination,
  sameDestination,
  type WorldDestination
} from './destination';

import {
  WORLD_REFRESH_INTERVAL,
  WORLD_MIN_PUBLICATION_INTERVAL
} from './protocol';

export type WorldDelivery =
  | 'accepted'
  | 'rejected'
  | 'unknown';

export type WorldPhase =
  | 'idle'
  | 'connecting'
  | 'active'
  | 'leaving'
  | 'closed'
  | 'failed';

export interface WorldTransport {
  connect(
    receive: (payload: Uint8Array) => void,
    signal: AbortSignal,
    onConnectionLost?: () => void
  ): Promise<void>;

  send(
    payload: Uint8Array,
    signal: AbortSignal
  ): Promise<WorldDelivery>;

  close(): Promise<void>;
}

interface EngineOptions {
  readonly authorization: WorldAuthorization;
  readonly transport: WorldTransport;
  readonly verifyOwnership: VerifyWorldOwnership;
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
  readonly clock?: () => number;
  readonly onChange?: () => void;

  readonly policy: {
    allows(destination: WorldDestination): boolean;
  };
}

const usedAuthorizations =
  new WeakSet<WorldAuthorization>();

export function createWorldSyncEngine(
  options: EngineOptions
) {
  const {
    authorization,
    transport,
    policy
  } = options;

  const sourceClock = options.clock ?? Date.now;

  if (
    usedAuthorizations.has(authorization) ||
    options.signal.aborted ||
    options.isCurrent() !== true ||
    !authorization.isActive()
  ) {
    throw new Error('Invalid World engine authority');
  }

  usedAuthorizations.add(authorization);

  const lifetime = new AbortController();

  let phase: WorldPhase = 'idle';
  let lastTime = 0;
  let desired: WorldDestination | null = null;
  let attempted: WorldDestination | null = null;
  let published: WorldDestination | null = null;
  let lastAttemptAt: number | null = null;
  let delivery: WorldDelivery | null = null;
  let sending = false;
  let closing: Promise<void> | null = null;

  const owner = Object.freeze({});
  let ownsTransport = false;

  let timer: ReturnType<typeof setInterval> | null = null;

  function clock(): number {
    const now = sourceClock();

    if (
      !Number.isSafeInteger(now) ||
      now <= 0
    ) {
      throw new Error('Invalid World engine clock');
    }

    lastTime = Math.max(lastTime, now);

    return lastTime;
  }

  function current(): boolean {
    return (
      !lifetime.signal.aborted &&
      !options.signal.aborted &&
      options.isCurrent() === true
    );
  }

  const receiver = createWorldReceiver({
    verifyOwnership: options.verifyOwnership,
    signal: lifetime.signal,
    isCurrent: () =>
      current() &&
      (
        phase === 'idle' ||
        phase === 'connecting' ||
        phase === 'active'
      ),
    clock,
    policy
  });

  function notify(): void {
    try {
      options.onChange?.();
    } catch {
      // UI observers cannot interrupt protocol lifecycle.
    }
  }

  function snapshotDestination(
    destination: WorldDestination
  ): WorldDestination {
    const snapshot = decodeDestination(
      encodeDestination(destination)
    );

    if (policy.allows(snapshot) !== true) {
      throw new Error('Ineligible World destination');
    }

    return snapshot;
  }

  function finish(
    terminal: 'closed' | 'failed'
  ): Promise<void> {
    if (closing) return closing;

    phase = terminal;

    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }

    lifetime.abort();
    authorization.dispose();
    receiver.close();

    desired = null;
    attempted = null;
    published = null;
    delivery = null;

    options.signal.removeEventListener(
      'abort',
      cancel
    );

    closing = Promise.resolve()
      .then(async () => {
        await transport.close();

        if (ownsTransport) {
          releaseTransportOwnership(owner);
          ownsTransport = false;
        }
      })
      .catch(error => {
        phase = 'failed';

        // Retain ownership when cleanup is uncertain.
        throw error;
      })
      .finally(notify);

    notify();

    return closing;
  }

  function cancel(): void {
    void finish('closed').catch(() => {});
  }

  function requireActive(): void {
    if (
      phase !== 'active' ||
      !current() ||
      !authorization.isActive()
    ) {
      throw new Error('World engine inactive');
    }
  }

  async function transmit(
    payload: Uint8Array
  ): Promise<WorldDelivery> {
    const result = await transport.send(
      payload,
      lifetime.signal
    );

    if (
      result !== 'accepted' &&
      result !== 'rejected' &&
      result !== 'unknown'
    ) {
      return 'unknown';
    }

    return result;
  }

  async function pulse(): Promise<void> {
    if (phase !== 'active') return;

    if (
      !current() ||
      !authorization.isActive()
    ) {
      await finish('closed');
      return;
    }

    try {
      if (sending || !desired) return;

      const now = clock();

      const elapsed = lastAttemptAt === null
        ? Infinity
        : now - lastAttemptAt;

      const changed =
        !attempted ||
        !sameDestination(attempted, desired);

      if (
        elapsed < WORLD_MIN_PUBLICATION_INTERVAL ||
        (!changed && elapsed < WORLD_REFRESH_INTERVAL)
      ) {
        return;
      }

      const target = desired;

      sending = true;
      attempted = target;
      lastAttemptAt = now;

      notify();

      try {
        requireActive();

        const payload =
          await authorization.signOccupancy(target);

        requireActive();

        const result = await transmit(payload);

        requireActive();

        delivery = result;

        if (result === 'accepted') {
          published = target;
        }
      } finally {
        sending = false;
        notify();
      }
    } catch {
      await finish('failed');
    }
  }

  async function start(
    destination: WorldDestination
  ): Promise<void> {
    if (
      phase !== 'idle' ||
      !current() ||
      !authorization.isActive()
    ) {
      throw new Error('World engine cannot start');
    }

    desired = snapshotDestination(destination);

    try {
      acquireTransportOwnership(owner, 'world');
      ownsTransport = true;
    } catch (error) {
      authorization.dispose();
      await finish('failed');
      throw error;
    }

    phase = 'connecting';

    notify();

    try {
      if (
        phase !== 'connecting' ||
        !current()
      ) {
        throw new Error('World connection cancelled');
      }

      await transport.connect(
        payload => {
          if (
            !current() ||
            (
              phase !== 'connecting' &&
              phase !== 'active'
            )
          ) {
            return;
          }

          void receiver.receive(payload)
            .then(result => {
              if (
                result === 'accepted' &&
                current()
              ) {
                notify();
              }
            })
            .catch(() => {});
        },
        lifetime.signal,
        () => {
          if (
            phase === 'connecting' ||
            phase === 'active'
          ) {
            void finish('failed').catch(() => {});
          }
        }
      );

      if (
        phase !== 'connecting' ||
        !current() ||
        !authorization.isActive()
      ) {
        throw new Error('World connection cancelled');
      }

      phase = 'active';

      timer = setInterval(() => {
        void pulse().catch(() => {});

        // Refresh expiration-sensitive UI snapshots.
        notify();
      }, WORLD_MIN_PUBLICATION_INTERVAL);

      await pulse();

      requireActive();
    } catch (error) {
      await finish('failed');

      throw error;
    }
  }

  function setDestination(
    destination: WorldDestination
  ): void {
    requireActive();

    desired = snapshotDestination(destination);

    notify();

    // Unsent intermediate destinations are coalesced.
    void pulse().catch(() => {});
  }

  async function leave():
    Promise<WorldDelivery | null> {
    if (phase !== 'active') {
      await finish('closed');

      return null;
    }

    phase = 'leaving';

    notify();

    let result: WorldDelivery | null = null;

    try {
      // Never race departure against an active publication.
      // Remote occupancy expires if departure cannot be sent.
      if (
        !sending &&
        current() &&
        authorization.isActive()
      ) {
        const payload =
          await authorization.signDeparture();

        if (
          current() &&
          phase === 'leaving'
        ) {
          result = await transmit(payload);
        }
      }
    } catch {
      result = 'unknown';
    } finally {
      await finish('closed');
    }

    return result;
  }

  function getSnapshot() {
    const own = authorization.credential;

    const travelers =
      phase === 'active' &&
      current() &&
      desired !== null
        ? receiver.getTravelers(desired)
          .filter(traveler =>
            !(
              traveler.network === own.network &&
              traveler.fid === own.fid &&
              traveler.joinId === own.joinId &&
              traveler.credentialDigest ===
                own.credentialDigest
            )
          )
        : [];

    return Object.freeze({
      phase,
      destination: desired,
      lastAcceptedDestination: published,
      delivery,
      sending,
      travelers: Object.freeze(travelers)
    });
  }

  options.signal.addEventListener(
    'abort',
    cancel,
    { once: true }
  );

  if (!current()) cancel();

  return Object.freeze({
    start,
    setDestination,
    pulse,
    leave,
    close: () => finish('closed'),
    getSnapshot
  });
}
