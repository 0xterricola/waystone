export const PROFILE_CARD_TTL = 15_000;
export const PROFILE_CARD_LIMIT = 128;

interface Entry<T> {
  promise: Promise<T | null>;
  expiresAt: number | null;
}

function profileKey(value: unknown): number | null {
  if (typeof value === 'string') {
    if (!/^[1-9][0-9]{0,19}$/.test(value)) {
      return null;
    }

    const numeric = Number(value);

    if (String(numeric) !== value) return null;

    value = numeric;
  }

  return typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0
      ? value
      : null;
}

export function createProfileCardCache<T>(
  load: (fid: number) => Promise<T | null>,
  now: () => number = Date.now
) {
  const entries = new Map<number, Entry<T>>();

  const listeners =
    new Map<number, Set<() => void>>();

  function read(fid: number): Promise<T | null> {
    const key = profileKey(fid);

    if (key === null) return Promise.resolve(null);

    const existing = entries.get(key);

    if (existing &&
        (existing.expiresAt === null ||
          existing.expiresAt > now())) {
      entries.delete(key);
      entries.set(key, existing);
      return existing.promise;
    }

    entries.delete(key);

    const entry: Entry<T> = {
      promise: Promise.resolve(null),
      expiresAt: null
    };

    entry.promise = Promise.resolve()
      .then(() => load(key))
      .then(value => {
        // An invalidated or evicted request cannot
        // repopulate the cache with obsolete data.
        if (entries.get(key) !== entry) return null;

        if (value === null) {
          entries.delete(key);
          return null;
        }

        entry.expiresAt = now() + PROFILE_CARD_TTL;

        return value;
      })
      .catch(() => {
        if (entries.get(key) === entry) {
          entries.delete(key);
        }

        return null;
      });

    entries.set(key, entry);

    while (entries.size > PROFILE_CARD_LIMIT) {
      const oldest = entries.keys().next().value;

      if (oldest === undefined) break;

      entries.delete(oldest);
    }

    return entry.promise;
  }

  function subscribe(
    fid: number,
    callback: () => void
  ): () => void {
    const key = profileKey(fid);

    if (key === null) return () => {};

    const listener = () => callback();

    let group = listeners.get(key);

    if (!group) {
      group = new Set();
      listeners.set(key, group);
    }

    group.add(listener);

    return () => {
      group.delete(listener);

      if (group.size === 0 &&
          listeners.get(key) === group) {
        listeners.delete(key);
      }
    };
  }

  function invalidate(...fids: unknown[]): void {
    const keys = new Set(
      fids.map(profileKey).filter(
        (key): key is number => key !== null
      )
    );

    for (const key of keys) {
      entries.delete(key);

      for (const listener of [
        ...(listeners.get(key) ?? [])
      ]) {
        try {
          listener();
        } catch {
          // Observer failures must not change
          // the outcome of confirmed publishing.
        }
      }
    }
  }

  return Object.freeze({
    read,
    subscribe,
    invalidate
  });
}
