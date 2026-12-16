export const MAX_TAVERN_PAYLOAD = 16 * 1024;

export type TransportPhase =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'failed'
  | 'closed';

export type SendOutcome = 'accepted' | 'unknown';

export class TavernCleanupError extends Error {
  constructor(readonly errors: readonly unknown[]) {
    super('Tavern resource cleanup could not be confirmed');
    this.name = 'TavernCleanupError';
  }
}

export interface TavernConnection {
  send(
    payload: Uint8Array,
    signal: AbortSignal
  ): Promise<SendOutcome>;

  close(): Promise<void>;
}

export interface TavernTransportBackend {
  open(
    signal: AbortSignal,
    receive: (payload: Uint8Array) => void,
    onConnectionLost: () => void
  ): Promise<TavernConnection>;
}

function validPayload(payload: unknown): payload is Uint8Array {
  return payload instanceof Uint8Array &&
    payload.byteLength > 0 &&
    payload.byteLength <= MAX_TAVERN_PAYLOAD;
}

function abortable<T>(
  operation: Promise<T>,
  signal: AbortSignal
): Promise<T> {
  return new Promise((resolve, reject) => {
    function cleanup() {
      signal.removeEventListener('abort', aborted);
    }

    function aborted() {
      cleanup();
      reject(signal.reason);
    }

    operation.then(
      result => {
        cleanup();
        resolve(result);
      },
      error => {
        cleanup();
        reject(error);
      }
    );

    if (signal.aborted) {
      aborted();
    } else {
      signal.addEventListener('abort', aborted, {
        once: true
      });
    }
  });
}

export function createTavernTransport(
  backend: TavernTransportBackend,
  receive: (payload: Uint8Array) => void,
  onFailure?: () => void
) {
  const lifetime = new AbortController();

  let phase: TransportPhase = 'idle';
  let opening: Promise<TavernConnection> | null = null;
  let connection: TavernConnection | null = null;
  let closing: Promise<void> | null = null;
  let sending = false;

  function release(): Promise<void> {
    if (!closing) {
      closing = (async () => {
        const resource = await opening?.catch(error => {
          if (error instanceof TavernCleanupError) {
            throw error;
          }

          return null;
        });

        if (resource) await resource.close();
        connection = null;
      })();
    }

    return closing;
  }

  function fail(): void {
    if (
      phase === 'closed' ||
      phase === 'failed'
    ) return;

    phase = 'failed';
    lifetime.abort();

    // Explicit close() retains access to cleanup errors.
    void release().catch(() => {});

    try {
      onFailure?.();
    } catch {
      // Observer failure cannot interrupt cleanup.
    }
  }

  async function connect(): Promise<void> {
    if (phase !== 'idle') {
      throw new Error('Transport is single-use');
    }

    phase = 'connecting';

    const signal = AbortSignal.any([
      lifetime.signal,
      AbortSignal.timeout(30_000)
    ]);

    opening = Promise.resolve().then(() => {
      signal.throwIfAborted();

      return backend.open(signal, payload => {
        if (
          phase !== 'connected' ||
          lifetime.signal.aborted ||
          !validPayload(payload)
        ) return;

        try {
          receive(new Uint8Array(payload));
        } catch {
          // Consumer failure must not interrupt
          // transport subscription processing.
        }
      }, () => {
        if (
          phase === 'connecting' ||
          phase === 'connected'
        ) {
          fail();
        }
      });
    });

    try {
      const resource = await abortable(opening, signal);

      signal.throwIfAborted();

      connection = resource;
      phase = 'connected';
    } catch (error) {
      fail();
      throw error;
    }
  }

  async function send(
    payload: Uint8Array
  ): Promise<SendOutcome> {
    if (!validPayload(payload)) {
      throw new Error('Invalid Tavern payload');
    }

    if (
      phase !== 'connected' ||
      !connection ||
      sending ||
      lifetime.signal.aborted
    ) {
      throw new Error('Tavern transport unavailable');
    }

    const snapshot = new Uint8Array(payload);
    const resource = connection;

    const signal = AbortSignal.any([
      lifetime.signal,
      AbortSignal.timeout(15_000)
    ]);

    sending = true;

    try {
      const operation = Promise.resolve().then(() => {
        signal.throwIfAborted();
        return resource.send(snapshot, signal);
      });

      const result = await abortable(operation, signal);

      signal.throwIfAborted();

      return result === 'accepted'
        ? 'accepted'
        : 'unknown';
    } catch {
      if (signal.aborted) fail();

      // No automatic retry after ambiguous submission.
      return 'unknown';
    } finally {
      sending = false;
    }
  }

  function close(): Promise<void> {
    phase = 'closed';
    lifetime.abort();
    return release();
  }

  return Object.freeze({
    getPhase: () => phase,
    connect,
    send,
    close
  });
}
