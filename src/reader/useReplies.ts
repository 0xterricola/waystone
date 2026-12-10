import { useEffect, useState } from 'react';
import type { Cast } from '../protocol/api';
import {
  cachedReplies,
  discoverReplies,
  replyKey,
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

    let active = true;
    const cached = cachedReplies(cast);

    if (cached) {
      setState({ key, status: 'ready', result: cached });
      return;
    }

    setState({ key, status: 'loading' });

    const timer = window.setTimeout(() => {
      discoverReplies(cast).then(result => {
        if (active) {
          setState({ key, status: 'ready', result });
        }
      }).catch(() => {
        if (active) {
          setState({ key, status: 'error' });
        }
      });
    }, 350);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [key]);

  if (state.key !== key) {
    return { key, status: 'loading' } as ReplyState;
  }

  return state;
}
