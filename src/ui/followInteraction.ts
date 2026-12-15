export type FollowInteractionStatus =
  | 'idle'
  | 'loading'
  | 'following'
  | 'not-following'
  | 'unavailable';

export function followInteractionTarget(
  cast: {
    readonly network: string;
    readonly fid: number;
  } | null | undefined,
  actor: string | null
): string | null {
  if (!cast ||
      cast.network !== 'hypersnap' ||
      !Number.isSafeInteger(cast.fid) ||
      cast.fid <= 0 ||
      typeof actor !== 'string' ||
      !/^[1-9][0-9]{0,19}$/.test(actor) ||
      BigInt(actor) > 18446744073709551615n) {
    return null;
  }

  const target = String(cast.fid);

  return target === actor ? null : target;
}

export function desiredFollowState(
  status: FollowInteractionStatus
): boolean | null {
  if (status === 'not-following') return true;
  if (status === 'following') return false;

  return null;
}

export function followInteractionLabel(
  status: FollowInteractionStatus
): string {
  switch (status) {
    case 'following':
      return 'Unfollow character';
    case 'not-following':
      return 'Follow character';
    case 'loading':
      return 'Checking relationship…';
    case 'unavailable':
      return 'Relationship unavailable';
    default:
      return 'Follow / unfollow';
  }
}
