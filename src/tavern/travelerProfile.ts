import {
  identityId,
  type PlayerIdentity
} from '../auth/identity';

export const TRAVELER_PROFILE_TTL = 300_000;
export const TRAVELER_PROFILE_FAILURE_TTL = 30_000;
export const TRAVELER_PROFILE_CACHE_LIMIT = 256;
export const TRAVELER_PROFILE_CONCURRENCY = 4;

export interface TravelerProfile {
  readonly identity: string;
  readonly username?: string;
  readonly display?: string;
  readonly pfp?: string;
}

function safeText(
  value: unknown,
  maxLength: number
): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length > maxLength ||
    /[\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/u.test(value) ||
    /[\ud800-\udfff]/u.test(value)
  ) return undefined;

  return value.trim() || undefined;
}

function safeAvatar(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    value.length > 2048
  ) return undefined;

  try {
    const url = new URL(value);

    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password
    ) return undefined;

    return url.href;
  } catch {
    return undefined;
  }
}

function object(
  value: unknown
): Record<string, unknown> | undefined {
  return value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
      ? value as Record<string, unknown>
      : undefined;
}

export function parseTravelerProfile(
  account: PlayerIdentity,
  payload: unknown
): TravelerProfile | null {
  const identity = identityId(account);
  const numeric = Number(account.fid);

  if (!Number.isSafeInteger(numeric)) return null;

  const messages = object(payload)?.messages;

  if (!Array.isArray(messages) || messages.length > 128) {
    return null;
  }

  let username: string | undefined;
  let display: string | undefined;
  let pfp: string | undefined;

  for (const message of messages) {
    const data = object(object(message)?.data);

    if (
      !data ||
      (
        data.fid !== numeric &&
        data.fid !== account.fid
      )
    ) continue;

    const body = object(data.userDataBody);

    if (!body) continue;

    switch (body.type) {
      case 'USER_DATA_TYPE_USERNAME':
        username = safeText(body.value, 128);
        break;

      case 'USER_DATA_TYPE_DISPLAY':
        display = safeText(body.value, 128);
        break;

      case 'USER_DATA_TYPE_PFP':
        pfp = safeAvatar(body.value);
        break;
    }
  }

  if (!username && !display && !pfp) return null;

  return Object.freeze({
    identity,
    username,
    display,
    pfp
  });
}

interface Entry {
  promise: Promise<TravelerProfile | null>;
  expiresAt: number;
  pending: boolean;
}

export function createTravelerProfileCache(
  load: (
    account: PlayerIdentity,
    signal: AbortSignal
  ) => Promise<TravelerProfile | null>,
  clock: () => number = Date.now
) {
  const entries = new Map<string, Entry>();
  const lifetime = new AbortController();

  let active = 0;
  let closed = false;

  function read(
    account: PlayerIdentity
  ): Promise<TravelerProfile | null> {
    if (closed) return Promise.resolve(null);

    const identity = identityId(account);
    const numeric = Number(account.fid);

    if (!Number.isSafeInteger(numeric)) {
      return Promise.resolve(null);
    }

    const previous = entries.get(identity);

    if (
      previous &&
      (previous.pending || previous.expiresAt > clock())
    ) {
      return previous.promise;
    }

    if (active >= TRAVELER_PROFILE_CONCURRENCY) {
      return Promise.resolve(null);
    }

    entries.delete(identity);

    while (entries.size >= TRAVELER_PROFILE_CACHE_LIMIT) {
      const candidate = [...entries].find(
        ([, entry]) => !entry.pending
      );

      if (!candidate) return Promise.resolve(null);

      entries.delete(candidate[0]);
    }

    const target = Object.freeze({
      network: account.network,
      fid: account.fid
    });

    const entry: Entry = {
      promise: Promise.resolve(null),
      expiresAt: 0,
      pending: true
    };

    active++;

    entry.promise = Promise.resolve()
      .then(async () => {
        lifetime.signal.throwIfAborted();

        const result = await load(
          target,
          lifetime.signal
        );

        if (
          closed ||
          result?.identity !== identity
        ) return null;

        return result;
      })
      .catch(() => null)
      .then(result => {
        entry.expiresAt = clock() + (
          result
            ? TRAVELER_PROFILE_TTL
            : TRAVELER_PROFILE_FAILURE_TTL
        );

        return result;
      })
      .finally(() => {
        entry.pending = false;
        active--;
      });

    entries.set(identity, entry);

    return entry.promise;
  }

  function close(): void {
    closed = true;
    lifetime.abort();
    entries.clear();
  }

  return Object.freeze({ read, close });
}
