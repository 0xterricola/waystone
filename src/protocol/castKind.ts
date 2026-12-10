import type { Cast } from './api';

export type CastKind =
  | 'cast'
  | 'reply'
  | 'quote';

export function classifyCast(
  cast: Pick<Cast, 'parent' | 'embeds'>
): CastKind[] {
  const kinds: CastKind[] = [];

  if (cast.parent) {
    kinds.push('reply');
  }

  if (cast.embeds.some(embed => !!embed.castId)) {
    kinds.push('quote');
  }

  return kinds.length ? kinds : ['cast'];
}
