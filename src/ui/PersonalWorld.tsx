import { useEffect, useState } from 'react';
import {
  getCastsByFid,
  type Cast
} from '../protocol/api';

interface WorldState {
  status: 'loading' | 'ready' | 'error';
  casts: Cast[];
}

export function usePersonalWorld(character: Cast | null) {
  const [state, setState] = useState<WorldState>({
    status: 'loading',
    casts: []
  });

  useEffect(() => {
    if (!character) return;

    let active = true;

    setState({
      status: 'loading',
      casts: []
    });

    getCastsByFid(
      character.network,
      character.fid,
      50
    ).then(items => {
      if (!active) return;

      const unique = new Map<string, Cast>();

      for (const item of items) {
        if (
          item.network === character.network &&
          item.fid === character.fid &&
          !item.parent &&
          !item.parentUrl
        ) {
          unique.set(item.hash.toLowerCase(), item);
        }
      }

      setState({
        status: 'ready',
        casts: [...unique.values()]
          .sort((a, b) => b.ts - a.ts)
      });
    }).catch(() => {
      if (active) {
        setState({
          status: 'error',
          casts: []
        });
      }
    });

    return () => { active = false; };
  }, [character]);

  return state;
}
