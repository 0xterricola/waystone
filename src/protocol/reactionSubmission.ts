const SUBMISSION_URLS = Object.freeze({
  hypersnap: 'https://haatz.quilibrium.com/v1/submitMessage',
  farcaster: 'https://snap.farcaster.xyz:3381/v1/submitMessage'
} as const);

type SubmissionNetwork = keyof typeof SUBMISSION_URLS;

const MAX_ENVELOPE_BYTES = 16384;
const SUBMISSION_TIMEOUT = 20000;

export type SubmissionResult =
  | { readonly status: 'accepted'; readonly httpStatus: number }
  | { readonly status: 'rejected'; readonly httpStatus: number }
  | { readonly status: 'unknown'; readonly httpStatus?: number };

function createNetworkSubmission(
  network: SubmissionNetwork,
  transport: typeof fetch
) {
  const destination = SUBMISSION_URLS[network];

  if (typeof transport !== 'function') {
    throw new Error('Submission transport required');
  }

  async function submit(
    bytes: Uint8Array,
    signal: AbortSignal
  ): Promise<SubmissionResult> {
    signal.throwIfAborted();

    if (!(bytes instanceof Uint8Array) ||
        bytes.byteLength === 0 ||
        bytes.byteLength > MAX_ENVELOPE_BYTES) {
      throw new Error('Invalid signed envelope length');
    }

    const snapshot = new Uint8Array(bytes);

    const requestSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(SUBMISSION_TIMEOUT)
    ]);

    requestSignal.throwIfAborted();

    try {
      const response = await transport(destination, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream'
        },
        body: snapshot,
        signal: requestSignal,
        credentials: 'omit',
        redirect: 'error',
        cache: 'no-store',
        referrerPolicy: 'no-referrer'
      });

      void response.body?.cancel().catch(() => {});

      if (requestSignal.aborted) {
        return { status: 'unknown' };
      }

      if (response.ok) {
        return {
          status: 'accepted',
          httpStatus: response.status
        };
      }

      // Preserve the established Hypersnap rejection contract.
      // Native Farcaster errors remain uncertain until its
      // admission semantics have been independently validated.
      if (network === 'hypersnap' &&
          [400, 401, 403, 404, 413, 415, 422]
            .includes(response.status)) {
        return {
          status: 'rejected',
          httpStatus: response.status
        };
      }

      return {
        status: 'unknown',
        httpStatus: response.status
      };
    } catch {
      // The request may have reached the node.
      // Never automatically retry an ambiguous submission.
      return { status: 'unknown' };
    }
  }

  return Object.freeze({ submit });
}


export function createReactionSubmission(
  transport: typeof fetch = fetch
) {
  return createNetworkSubmission('hypersnap', transport);
}

// Explicit transport injection during offline development.
// Do not connect this factory to live publishing until native
// browser compatibility and security acceptance are established.
export function createFarcasterSubmission(
  transport: typeof fetch
) {
  return createNetworkSubmission('farcaster', transport);
}
