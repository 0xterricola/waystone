import {
  createTavernTransport,
  TavernCleanupError,
  type TavernTransportBackend
} from '../tavern/transport';

import type {
  WorldTransport
} from './syncEngine';

export const WORLD_CLEANUP_TIMEOUT = 10_000;

export function createWorldTransport(
  backend: TavernTransportBackend
): WorldTransport {
  let transport:
    ReturnType<typeof createTavernTransport> | null =
      null;

  let closing: Promise<void> | null = null;

  let closed = false;
  let used = false;

  let connectionSignal: AbortSignal | null = null;

  function close(): Promise<void> {
    if (closing) return closing;

    closed = true;

    connectionSignal?.removeEventListener(
      'abort',
      cancel
    );

    connectionSignal = null;

    const resource = transport;

    closing = (async () => {
      if (!resource) return;

      let timer:
        ReturnType<typeof setTimeout> | undefined;

      try {
        await Promise.race([
          resource.close(),

          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              reject(new TavernCleanupError([
                new Error(
                  'World cleanup deadline exceeded'
                )
              ]));
            }, WORLD_CLEANUP_TIMEOUT);
          })
        ]);
      } finally {
        clearTimeout(timer);
      }
    })();

    return closing;
  }

  function cancel(): void {
    void close().catch(() => {});
  }

  async function connect(
    receive: (payload: Uint8Array) => void,
    signal: AbortSignal,
    onConnectionLost?: () => void
  ): Promise<void> {
    signal.throwIfAborted();

    if (used || closed) {
      throw new Error(
        'World transport is single-use'
      );
    }

    used = true;

    connectionSignal = signal;

    transport = createTavernTransport(
      backend,
      payload => {
        if (
          !closed &&
          !signal.aborted
        ) {
          receive(payload);
        }
      },
      () => {
        if (!closed && !signal.aborted) {
          onConnectionLost?.();
        }
      }
    );

    signal.addEventListener(
      'abort',
      cancel,
      { once: true }
    );

    try {
      await transport.connect();

      signal.throwIfAborted();

      if (
        closed ||
        transport.getPhase() !== 'connected'
      ) {
        throw new Error(
          'World connection unavailable'
        );
      }
    } catch (error) {
      await close();

      throw error;
    }
  }

  async function send(
    payload: Uint8Array,
    signal: AbortSignal
  ) {
    signal.throwIfAborted();

    if (
      closed ||
      !transport ||
      transport.getPhase() !== 'connected' ||
      connectionSignal?.aborted
    ) {
      throw new Error(
        'World transport unavailable'
      );
    }

    const cancelSend = () => cancel();

    signal.addEventListener(
      'abort',
      cancelSend,
      { once: true }
    );

    try {
      const result =
        await transport.send(payload);

      signal.throwIfAborted();

      return result;
    } finally {
      signal.removeEventListener(
        'abort',
        cancelSend
      );
    }
  }

  return Object.freeze({
    connect,
    send,
    close
  });
}
