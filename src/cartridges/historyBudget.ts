import type { Cast, Network } from '../protocol/api';
import type { Cartridge } from './cartridge';

export const HISTORY_LIMITS = Object.freeze({
  requests: 160,
  concurrency: 4,
  pageSize: 20,
  retained: 1000
});

export interface History {
  casts: Cast[];
  loading: boolean;
  failures: number;
}

type Job = {
  network: Network;
  fid: number;
};

type CastList = {
  network: Network;
  casts: Cast[];
};

type FetchCasts = (
  network: Network,
  fid: number,
  pageSize: number,
  signal: AbortSignal
) => Promise<Cast[]>;

type Merge = (lists: CastList[]) => Cast[];

export function planHistoryJobs(
  cartridge: Cartridge
): Job[] {
  const networks: Network[] =
    cartridge.network === 'combined'
      ? ['farcaster', 'hypersnap']
      : [cartridge.network];

  const jobs: Job[] = [];

  for (const fid of new Set(cartridge.accounts)) {
    for (const network of networks) {
      if (
        network === 'farcaster' &&
        fid >= 4294967296
      ) continue;

      jobs.push({ network, fid });

      if (jobs.length >= HISTORY_LIMITS.requests) {
        return jobs;
      }
    }
  }

  return jobs;
}

export async function loadBoundedHistory(
  cartridge: Cartridge,
  signal: AbortSignal,
  fetchCasts: FetchCasts,
  merge: Merge,
  publish: (history: History) => void
): Promise<void> {
  const jobs = planHistoryJobs(cartridge);
  let retained: Cast[] = [];
  let failures = 0;

  if (signal.aborted) return;

  if (!jobs.length) {
    publish({ casts: [], loading: false, failures });
    return;
  }

  for (
    let i = 0;
    i < jobs.length;
    i += HISTORY_LIMITS.concurrency
  ) {
    if (signal.aborted) return;

    const batch = await Promise.all(
      jobs.slice(i, i + HISTORY_LIMITS.concurrency)
        .map(async job => {
          try {
            const casts = await fetchCasts(
              job.network,
              job.fid,
              HISTORY_LIMITS.pageSize,
              signal
            );

            return {
              network: job.network,
              casts: casts
                .slice(0, HISTORY_LIMITS.pageSize)
                .filter(c =>
                  c.fid === job.fid &&
                  c.network === job.network
                )
            };
          } catch {
            if (!signal.aborted) failures++;

            return {
              network: job.network,
              casts: []
            };
          }
        })
    );

    if (signal.aborted) return;

    retained = merge([
      { network: 'farcaster', casts: retained },
      ...batch
    ]).slice(0, HISTORY_LIMITS.retained);

    publish({
      casts: retained,
      loading:
        i + HISTORY_LIMITS.concurrency < jobs.length,
      failures
    });
  }
}
