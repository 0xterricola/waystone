import { getReplies, type Cast } from '../protocol/api';

const MAX_ENTRIES = 128;
const TTL_MS = 60_000;
const PAGE_SIZE = 50;

export interface ReplyResult {
  replies: Cast[];
  truncated: boolean;
}

interface Entry {
  result: ReplyResult;
  expires: number;
}

const cache = new Map<string, Entry>();
const pending = new Map<string, Promise<ReplyResult>>();

export function replyKey(cast: Cast): string {
  return `${cast.network}:${cast.fid}:${cast.hash.toLowerCase()}`;
}

export function cachedReplies(cast: Cast): ReplyResult | undefined {
  const key = replyKey(cast);
  const entry = cache.get(key);

  if (!entry) return undefined;

  if (entry.expires <= Date.now()) {
    cache.delete(key);
    return undefined;
  }

  cache.delete(key);
  cache.set(key, entry);

  return entry.result;
}

export function discoverReplies(cast: Cast): Promise<ReplyResult> {
  const key = replyKey(cast);
  const cached = cachedReplies(cast);

  if (cached) return Promise.resolve(cached);

  const existing = pending.get(key);
  if (existing) return existing;

  const request = getReplies(
    cast.network,
    { fid: cast.fid, hash: cast.hash },
    PAGE_SIZE
  ).then(items => {
    const unique = new Map<string, Cast>();

    for (const item of items) {
      if (
        item.network === cast.network &&
        item.parent?.fid === cast.fid &&
        item.parent.hash.toLowerCase() === cast.hash.toLowerCase() &&
        item.hash.toLowerCase() !== cast.hash.toLowerCase()
      ) {
        unique.set(replyKey(item), item);
      }
    }

    const result: ReplyResult = {
      replies: [...unique.values()]
        .sort((a, b) => a.ts - b.ts)
        .slice(0, PAGE_SIZE),
      truncated: items.length >= PAGE_SIZE
    };

    cache.set(key, {
      result,
      expires: Date.now() + TTL_MS
    });

    while (cache.size > MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }

    return result;
  }).finally(() => {
    pending.delete(key);
  });

  pending.set(key, request);
  return request;
}
