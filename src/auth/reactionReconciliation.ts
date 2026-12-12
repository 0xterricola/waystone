import { abortable } from './abortable';

const ATTEMPTS = 5;
const INTERVAL = 2000;
const TIMEOUT = 45000;

function pause(
  milliseconds: number,
  signal: AbortSignal
): Promise<void> {
  signal.throwIfAborted();

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, milliseconds);

    function cancel(): void {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      reject(signal.reason);
    }

    signal.addEventListener('abort', cancel, {
      once: true
    });
  });
}

export function createReactionReconciliation(
  wait: typeof pause = pause
) {
  async function confirm<T>(
    read: (signal: AbortSignal) => Promise<T>,
    matches: (value: T) => boolean,
    signal: AbortSignal
  ): Promise<T> {
    signal.throwIfAborted();

    const operationSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(TIMEOUT)
    ]);

    let lastError: unknown =
      new Error('Remote state not confirmed');

    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      operationSignal.throwIfAborted();

      try {
        const result = await abortable(
          read(operationSignal),
          operationSignal
        );

        operationSignal.throwIfAborted();

        if (matches(result)) {
          return result;
        }

        lastError = new Error('Remote state not confirmed');
      } catch (error) {
        operationSignal.throwIfAborted();
        lastError = error;
      }

      if (attempt + 1 < ATTEMPTS) {
        await abortable(
          wait(INTERVAL, operationSignal),
          operationSignal
        );
      }
    }

    throw lastError;
  }

  return Object.freeze({ confirm });
}
