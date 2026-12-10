import { useEffect, useState } from 'react';
import { getCastsByFid } from '../protocol/api';
import { mergeByHash } from '../protocol/sources';
import type { Cartridge } from './cartridge';
import {
  loadBoundedHistory,
  type History
} from './historyBudget';

export function useCartridgeHistory(
  cartridge: Cartridge | 'live'
): History {
  const [history, setHistory] = useState<History>({
    casts: [],
    loading: cartridge !== 'live',
    failures: 0
  });

  useEffect(() => {
    const controller = new AbortController();

    setHistory({
      casts: [],
      loading: cartridge !== 'live',
      failures: 0
    });

    if (cartridge === 'live') return;

    void loadBoundedHistory(
      cartridge,
      controller.signal,
      getCastsByFid,
      mergeByHash,
      setHistory
    );

    return () => controller.abort();
  }, [cartridge]);

  return history;
}
