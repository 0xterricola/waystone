import { useEffect, useState } from 'react';
import {
  getCastsByFid,
  type Cast,
  type Network
} from '../protocol/api';
import { mergeByHash } from '../protocol/sources';
import type { Cartridge } from './cartridge';

interface History {
  casts: Cast[];
  loading: boolean;
  failures: number;
}

export function useCartridgeHistory(
  cartridge: Cartridge | 'live'
): History {
  const [history, setHistory] = useState<History>({
    casts: [],
    loading: cartridge !== 'live',
    failures: 0
  });

  useEffect(() => {
    if (cartridge === 'live') return;

    let cancelled = false;
    let failures = 0;

    const results: {
      network: Network;
      casts: Cast[];
    }[] = [];

    const networks: Network[] =
      cartridge.network === 'combined'
        ? ['farcaster', 'hypersnap']
        : [cartridge.network];

    const jobs = [...new Set(cartridge.accounts)]
      .flatMap(fid =>
        networks
          .filter(network =>
            network === 'hypersnap' || fid < 4294967296
          )
          .map(network => ({ fid, network }))
      );

    async function load() {
      for (let i = 0; i < jobs.length; i += 4) {
        if (cancelled) return;

        await Promise.all(
          jobs.slice(i, i + 4).map(async job => {
            try {
              const casts = await getCastsByFid(
                job.network,
                job.fid,
                20
              );

              if (!cancelled) {
                results.push({
                  network: job.network,
                  casts
                });
              }
            } catch {
              failures++;
            }
          })
        );

        if (cancelled) return;

        setHistory({
          casts: mergeByHash(results).slice(0, 3000),
          loading: i + 4 < jobs.length,
          failures
        });
      }
    }

    void load();

    return () => {
      cancelled = true;
    };
  }, [cartridge]);

  return history;
}
