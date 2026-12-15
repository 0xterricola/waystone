import { useEffect, useState } from 'react';
import type { Cast } from '../protocol/api';
import {
  cachedReplies,
  discoverReplies,
  replyKey,
  subscribeReplyInvalidation,
  type ReplyResult
} from './replies';

interface ReplyState {
  key: string;
  status: 'loading' | 'ready' | 'error';
  result?: ReplyResult;
}

export function useReplies(cast: Cast | undefined) {
  const key = cast ? replyKey(cast) : '';
  const [state, setState] = useState<ReplyState>({
    key: '',
    status: 'loading'
  });

  useEffect(() => {
    if (!cast) return;

    const target = cast;
    let active = true;
    let generation = 0;
    let timer: number | undefined;

    function load(delay: number) {
      const current = ++generation;

      window.clearTimeout(timer);

      const cached = cachedReplies(target);

      if (cached) {
        setState({ key, status: 'ready', result: cached });
        return;
      }

      setState({ key, status: 'loading' });

      timer = window.setTimeout(() => {
        discoverReplies(target).then(result => {
          if (active && generation === current) {
            setState({ key, status: 'ready', result });
          }
        }).catch(() => {
          if (active && generation === current) {
            setState({ key, status: 'error' });
          }
        });
      }, delay);
    }

    const unsubscribe = subscribeReplyInvalidation(
      target,
      () => load(750)
    );

    load(350);

    return () => {
      active = false;
      generation++;
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [key]);

  if (state.key !== key) {
    return { key, status: 'loading' } as ReplyState;
  }

  return state;
}
