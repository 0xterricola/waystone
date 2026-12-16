import {
  encodeTavernConversationFrame
} from './conversationFrame';

import {
  validateConversationText
} from './conversationStatement';

import type {
  TavernAuthorization
} from './authorization';

import {
  createTavernTransport,
  type TavernTransportBackend,
  type SendOutcome
} from './transport';

import {
  createTavernReceiver
} from './receiver';

import {
  encodeTavernPresenceFrame
} from './presenceFrame';

import type {
  PresenceKind
} from './presenceStatement';

export const HEARTBEAT_INTERVAL = 20_000;
export const PRESENCE_PULSE_INTERVAL = 1000;

export type PresencePhase =
  | 'idle'
  | 'connecting'
  | 'active'
  | 'leaving'
  | 'closed'
  | 'failed';

interface EngineOptions {
  readonly authorization: TavernAuthorization;
  readonly backend: TavernTransportBackend;
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
  readonly clock?: () => number;
  readonly onChange?: () => void;
  readonly receiverOptions?:
    Parameters<typeof createTavernReceiver>[0];
  readonly schedulePulse?: (
    callback: () => void
  ) => () => void;
}

function defaultSchedule(
  callback: () => void
): () => void {
  const timer = setInterval(
    callback,
    PRESENCE_PULSE_INTERVAL
  );

  return () => clearInterval(timer);
}

export function createTavernPresenceEngine(
  options: EngineOptions
) {
  const {
    authorization: auth,
    backend,
    signal,
    isCurrent,
    onChange
  } = options;

  signal.throwIfAborted();

  const sourceClock = options.clock ?? Date.now;
  const schedule = options.schedulePulse ??
    defaultSchedule;

  let observedTime = 0;

  function clock(): number {
    const now = sourceClock();

    if (!Number.isSafeInteger(now) || now <= 0) {
      throw new Error('Invalid Tavern presence clock');
    }

    observedTime = Math.max(observedTime, now);
    return observedTime;
  }

  const receiver = createTavernReceiver({
    ...options.receiverOptions,
    clock
  });

  let phase: PresencePhase = 'idle';

  let delivery: SendOutcome | null = null;
  let nextHeartbeat = 0;
  let sending = false;
  let conversationDelivery: SendOutcome | null = null;

  let stopPulse: (() => void) | undefined;
  let closing: Promise<void> | undefined;

  function getPhase(): PresencePhase {
    return phase;
  }

  function notify(): void {
    try {
      onChange?.();
    } catch {
      // Presentation errors cannot alter protocol state.
    }
  }

  const transport = createTavernTransport(
    backend,
    payload => {
      if (
        phase !== 'connecting' &&
        phase !== 'active'
      ) return;

      void receiver.receive(payload).then(outcome => {
        if (
          outcome === 'accepted' &&
          phase === 'active'
        ) {
          notify();
        }
      }).catch(() => {});
    }
  );

  function finish(
    terminal: 'closed' | 'failed'
  ): Promise<void> {
    if (closing) return closing;

    phase = terminal;

    stopPulse?.();
    stopPulse = undefined;

    signal.removeEventListener('abort', cancel);

    auth.dispose();
    receiver.close();

    closing = transport.close().catch(error => {
      phase = 'failed';
      notify();
      throw error;
    });

    // Prevent unhandled rejection for event-driven
    // shutdown while preserving rejection for callers.
    void closing.catch(() => {});

    notify();

    return closing;
  }

  function cancel(): void {
    void finish('closed').catch(() => {});
  }

  signal.addEventListener('abort', cancel, {
    once: true
  });

  function requireContext(
    expected: PresencePhase,
    requireAuthorization = true
  ): void {
    signal.throwIfAborted();

    if (
      phase !== expected ||
      isCurrent() !== true ||
      (
        requireAuthorization &&
        !auth.isActive()
      )
    ) {
      throw new Error('Tavern visit unavailable');
    }
  }

  async function transmit(
    kind: PresenceKind,
    expected: PresencePhase
  ): Promise<SendOutcome> {
    requireContext(expected);

    // Leave signing disposes the authorization.
    // Snapshot the public credential first.
    const credentialBytes = auth.copyCredentialBytes();

    const statement = await auth.signPresence(kind);

    requireContext(
      expected,
      kind !== 'leave'
    );

    if (transport.getPhase() !== 'connected') {
      throw new Error('Tavern transport unavailable');
    }

    const frame = encodeTavernPresenceFrame(
      credentialBytes,
      statement
    );

    const outcome = await transport.send(frame);

    requireContext(
      expected,
      kind !== 'leave'
    );

    if (transport.getPhase() !== 'connected') {
      throw new Error('Tavern transport disconnected');
    }

    delivery = outcome;

    return outcome;
  }

  async function start(): Promise<void> {
    if (phase !== 'idle') {
      throw new Error('Tavern visit already started');
    }

    phase = 'connecting';

    notify();

    try {
      requireContext('connecting');

      await transport.connect();

      requireContext('connecting');

      const startedAt = clock();

      await transmit('join', 'connecting');

      requireContext('connecting');

      nextHeartbeat =
        startedAt + HEARTBEAT_INTERVAL;

      phase = 'active';

      stopPulse = schedule(() => {
        void pulse();
      });

      notify();
    } catch (error) {
      if (
        getPhase() !== 'closed' &&
        getPhase() !== 'failed'
      ) {
        void finish('failed').catch(() => {});
      }

      throw error;
    }
  }

  async function pulse(): Promise<void> {
    if (phase !== 'active') return;

    try {
      requireContext('active');

      if (transport.getPhase() !== 'connected') {
        throw new Error('Tavern transport disconnected');
      }

      const now = clock();

      if (sending || now < nextHeartbeat) {
        // Refresh roster expiration even when no
        // new network messages have arrived.
        notify();
        return;
      }

      sending = true;
      nextHeartbeat = now + HEARTBEAT_INTERVAL;

      try {
        await transmit('heartbeat', 'active');
      } finally {
        sending = false;
      }

      if (getPhase() === 'active') notify();
    } catch {
      if (getPhase() === 'active') {
        void finish('failed').catch(() => {});
      }
    }
  }

  async function sendConversation(
    text: string
  ): Promise<SendOutcome> {
    validateConversationText(text);
    requireContext('active');

    if (
      sending ||
      transport.getPhase() !== 'connected'
    ) {
      throw new Error('Tavern conversation unavailable');
    }

    sending = true;
    conversationDelivery = null;
    notify();

    try {
      const credentialBytes = auth.copyCredentialBytes();
      const statement = await auth.signConversation(text);

      requireContext('active');

      if (transport.getPhase() !== 'connected') {
        throw new Error('Tavern transport unavailable');
      }

      const frame = encodeTavernConversationFrame(
        credentialBytes,
        statement
      );

      const outcome = await transport.send(frame);

      requireContext('active');

      if (transport.getPhase() !== 'connected') {
        throw new Error('Tavern transport disconnected');
      }

      conversationDelivery = outcome;

      // Reconcile acknowledged submissions through the same
      // authenticated receiver used for remote conversations.
      // Network echoes share the semantic replay identity.
      if (outcome === 'accepted') {
        await receiver.receive(frame);
        requireContext('active');
      }

      return outcome;
    } catch (error) {
      if (
        getPhase() === 'active' &&
        (
          !auth.isActive() ||
          transport.getPhase() !== 'connected' ||
          signal.aborted ||
          isCurrent() !== true
        )
      ) {
        void finish('failed').catch(() => {});
      }

      throw error;
    } finally {
      sending = false;

      if (getPhase() === 'active') notify();
    }
  }

  async function leave():
    Promise<SendOutcome | 'not-sent'> {
    if (
      phase !== 'active' ||
      sending ||
      !auth.isActive() ||
      signal.aborted ||
      isCurrent() !== true
    ) {
      await finish('closed');
      return 'not-sent';
    }

    phase = 'leaving';

    stopPulse?.();
    stopPulse = undefined;

    notify();

    let outcome: SendOutcome = 'unknown';

    try {
      outcome = await transmit(
        'leave',
        'leaving'
      );
    } finally {
      await finish('closed');
    }

    return outcome;
  }

  function getSnapshot() {
    const players = phase === 'active'
      ? receiver.getPlayers().filter(player =>
          player.network !== auth.credential.network ||
          player.fid !== auth.credential.fid
        )
      : [];

    return Object.freeze({
      phase,
      delivery,
      conversationDelivery,
      sending,
      messages: phase === 'active'
        ? receiver.getMessages()
        : Object.freeze([]),
      players: Object.freeze(players)
    });
  }

  return Object.freeze({
    start,
    pulse,
    sendConversation,
    leave,
    close: () => finish('closed'),
    getPhase,
    getSnapshot
  });
}
