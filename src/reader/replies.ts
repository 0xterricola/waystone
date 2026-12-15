import { castRemovalKey } from '../protocol/castRemoval';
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

const listeners = new Map<string, Set<() => void>>();

export function subscribeReplyInvalidation(
  cast: Cast,
  callback: () => void
): () => void {
  const key = replyKey(cast);
  const listener = () => callback();

  let current = listeners.get(key);

  if (!current) {
    current = new Set();
    listeners.set(key, current);
  }

  current.add(listener);

  return () => {
    const registered = listeners.get(key);
    registered?.delete(listener);

    if (registered?.size === 0) {
      listeners.delete(key);
    }
  };
}

/**
 * Confirmed Hypersnap writes invalidate only Hypersnap
 * reply discovery. Farcaster has an independent graph.
 */
export function invalidateHypersnapReplies(
  target: { readonly fid: unknown; readonly hash: unknown }
): void {
  const identity = castRemovalKey(target.fid, target.hash);

  if (!identity) return;

  const key = `hypersnap:${identity}`;

  cache.delete(key);
  pending.delete(key);

  for (const listener of [...(listeners.get(key) ?? [])]) {
    try {
      listener();
    } catch {
      // Read-side failures cannot undo confirmed writes.
    }
  }
}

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

  const request: Promise<ReplyResult> = getReplies(
    cast.network,
    { fid: cast.fid, hash: cast.hash },
    PAGE_SIZE
  ).then(items => {
    // An invalidated request must never restore an old cache.
    // Existing consumers instead join fresh discovery.
    if (pending.get(key) !== request) {
      return discoverReplies(cast);
    }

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
  }, error => {
    if (pending.get(key) !== request) {
      return discoverReplies(cast);
    }

    throw error;
  }).finally(() => {
    // Do not remove a newer request for the same target.
    if (pending.get(key) === request) {
      pending.delete(key);
    }
  });

  pending.set(key, request);
  return request;
}


/**
 * Retain the selected reply across authoritative list
 * replacements without treating its array index as identity.
 */
export function reconcileReplyIndex(
  selected: Cast | undefined,
  previousIndex: number,
  next: readonly Cast[]
): number {
  if (next.length === 0) return 0;

  if (selected) {
    const identity = replyKey(selected);

    const index = next.findIndex(
      candidate => replyKey(candidate) === identity
    );

    if (index >= 0) return index;
  }

  return Math.max(
    0,
    Math.min(previousIndex, next.length - 1)
  );
}
