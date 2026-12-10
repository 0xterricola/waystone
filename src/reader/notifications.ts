interface NotificationCast {
  hash: string;
  ts: number;
}

export function collectArrivals(
  shown: readonly NotificationCast[],
  liveHashes: ReadonlySet<string>,
  knownHashes: ReadonlySet<string>,
  current: NotificationCast | undefined,
  ready: boolean
): string[] {
  if (!ready) return [];

  return shown.filter(item =>
    !knownHashes.has(item.hash) &&
    liveHashes.has(item.hash) &&
    item.hash !== current?.hash &&
    (!current || item.ts >= current.ts)
  ).map(item => item.hash);
}

export function reconcileUnread(
  previous: ReadonlySet<string>,
  visible: ReadonlySet<string>,
  arrivals: readonly string[],
  currentHash?: string
): ReadonlySet<string> {
  const next = new Set(previous);

  for (const hash of next) {
    if (!visible.has(hash) || hash === currentHash) {
      next.delete(hash);
    }
  }

  for (const hash of arrivals) {
    if (visible.has(hash) && hash !== currentHash) {
      next.add(hash);
    }
  }

  if (
    next.size === previous.size &&
    [...next].every(hash => previous.has(hash))
  ) {
    return previous;
  }

  return next;
}
