export function abortable<T>(
  operation: Promise<T>,
  signal: AbortSignal
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener('abort', abort);
      reject(signal.reason);
    };

    operation.then(
      value => {
        signal.removeEventListener('abort', abort);

        if (signal.aborted) {
          reject(signal.reason);
        } else {
          resolve(value);
        }
      },
      error => {
        signal.removeEventListener('abort', abort);
        reject(error);
      }
    );

    if (signal.aborted) {
      abort();
    } else {
      signal.addEventListener('abort', abort, {
        once: true
      });
    }
  });
}
