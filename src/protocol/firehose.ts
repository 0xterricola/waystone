import { castRemovalKey } from './castRemoval';
import { useSyncExternalStore } from 'react';
import { type Cast, type Network, getEvents, getShardHeads, toCast } from './api';

// Event ids are the block height shifted left by 14 bits.
const BLOCK_SHIFT = 16384;
const BACKFILL_BLOCKS = 1800; // roughly the last 30 minutes
const POLL_MS = 4000;
const MAX_CASTS = 3000;

/** A like, recast or follow aimed at an account someone's watching (for Notifications). */
export interface Action {
  kind: 'like' | 'recast' | 'follow';
  fid: number; // who did it
  network: Network;
  ts: number; // ms
  target?: { fid: number; hash: string }; // the cast, for likes and recasts
  targetFid: number; // whose cast or account
}

// Likes and follows are far too many to keep them all: only ones aimed at watched accounts are kept.
const watched = new Map<number, number>();

// Every like, recast and reply as it arrives, for whoever wants them (the counts under casts)
type LiveEvent = { kind: 'like' | 'recast' | 'reply'; hash: string; fid: number; ts: number };
let liveListener: ((e: LiveEvent) => void) | null = null;
export const onLiveEvent = (f: (e: LiveEvent) => void) => {
  liveListener = f;
};
export function watchAccount(fid: number) {
  watched.set(fid, (watched.get(fid) ?? 0) + 1);
  return () => {
    const n = (watched.get(fid) ?? 1) - 1;
    if (n > 0) watched.set(fid, n);
    else watched.delete(fid);
  };
}
const MAX_ACTIONS = 2000;
const isId = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;
const isHash = (h: unknown): h is string => typeof h === 'string' && /^0x[0-9a-f]{40}$/i.test(h);

export interface FirehoseSnapshot {
  actions: Action[]; // newest first
  casts: Cast[]; // newest first
  removed: Set<string>;
  status: 'loading' | 'live' | 'error';
  since?: number; // ms timestamp of the oldest backfilled cast
}

class Firehose {
  private cursors = new Map<number, number>();
  private seen = new Set<string>();
  private listeners = new Set<() => void>();
  private running = false;
  private timer?: ReturnType<typeof setTimeout>;
  private stopTimer?: ReturnType<typeof setTimeout>;
  snapshot: FirehoseSnapshot = { actions: [], casts: [], removed: new Set(), status: 'loading' };

  constructor(private network: Network) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    clearTimeout(this.stopTimer);
    if (!this.running) this.start();
    return () => {
      this.listeners.delete(listener);
      // Stop polling a board nobody is looking at.
      if (this.listeners.size === 0) this.stopTimer = setTimeout(() => this.stop(), 30000);
    };
  };

  private emit(patch: Partial<FirehoseSnapshot>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((l) => l());
  }

  confirmRemoval(fid: string, hash: string): void {
    const target = castRemovalKey(fid, hash);

    if (!target) {
      throw new Error('Invalid confirmed removal');
    }

    if (this.snapshot.removed.has(target)) return;

    const removed = new Set(this.snapshot.removed);
    removed.add(target);

    this.emit({ removed });
  }

  private start() {
    this.running = true;
    this.tick();
  }

  private stop() {
    this.running = false;
    clearTimeout(this.timer);
  }

  private async tick() {
    try {
      if (this.cursors.size === 0) {
        const heads = await getShardHeads(this.network);
        for (const h of heads) this.cursors.set(h.shard, Math.max(0, h.height - BACKFILL_BLOCKS) * BLOCK_SHIFT);
      }
      await Promise.all([...this.cursors.keys()].map((s) => this.drain(s)));
      this.emit({ status: 'live' });
    } catch {
      this.emit({ status: this.snapshot.casts.length ? 'live' : 'error' });
    }
    if (this.running) this.timer = setTimeout(() => this.tick(), POLL_MS);
  }

  private async drain(shard: number) {
    for (let page = 0; page < 10; page++) {
      const from = this.cursors.get(shard)!;
      const events = await getEvents(this.network, shard, from);
      if (!events.length) return;
      this.ingest(events);
      this.cursors.set(shard, events[events.length - 1].id + 1);
      if (events.length < 1000) return;
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private ingest(events: any[]) {
    const fresh: Cast[] = [];
    const acts: Action[] = [];
    let removed = this.snapshot.removed;
    for (const e of events) {
      if (e.type !== 'HUB_EVENT_TYPE_MERGE_MESSAGE') continue;
      const msg = e.mergeMessageBody?.message;
      const type = msg?.data?.type;
      if (type === 'MESSAGE_TYPE_CAST_ADD') {
        const cast = toCast(this.network, msg);
        if (cast && !this.seen.has(cast.hash)) {
          this.seen.add(cast.hash);
          fresh.push(cast);
          if (cast.parent) liveListener?.({ kind: 'reply', hash: cast.parent.hash, fid: cast.fid, ts: cast.ts });
        }
      } else if (type === 'MESSAGE_TYPE_REACTION_ADD') {
        const r = msg.data.reactionBody;
        const t = r?.targetCastId;
        const kind = r?.type === 'REACTION_TYPE_LIKE' ? 'like' : r?.type === 'REACTION_TYPE_RECAST' ? 'recast' : null;
        if (kind && t && isHash(t.hash) && isId(msg.data.fid) && Number.isSafeInteger(msg.data.timestamp))
          liveListener?.({ kind, hash: t.hash, fid: msg.data.fid, ts: (1609459200 + msg.data.timestamp) * 1000 });
        if (kind && t && watched.size && watched.has(t.fid) && isHash(t.hash) && isId(msg.data.fid) && Number.isSafeInteger(msg.data.timestamp)) {
          acts.push({ kind, fid: msg.data.fid, network: this.network, ts: (1609459200 + msg.data.timestamp) * 1000, target: { fid: t.fid, hash: t.hash }, targetFid: t.fid });
        }
      } else if (type === 'MESSAGE_TYPE_LINK_ADD' && watched.size) {
        const l = msg.data.linkBody;
        if (l?.type === 'follow' && watched.has(l.targetFid) && isId(msg.data.fid) && Number.isSafeInteger(msg.data.timestamp)) {
          acts.push({ kind: 'follow', fid: msg.data.fid, network: this.network, ts: (1609459200 + msg.data.timestamp) * 1000, targetFid: l.targetFid });
        }
      } else if (type === 'MESSAGE_TYPE_CAST_REMOVE') {
        const target = castRemovalKey(
          msg.data.fid,
          msg.data.castRemoveBody?.targetHash
        );

        if (target && !removed.has(target)) {
          if (removed === this.snapshot.removed) removed = new Set(removed);
          removed.add(target);
        }
      }
    }
    if (!fresh.length && !acts.length && removed === this.snapshot.removed) return;
    const casts = fresh.length ? [...fresh, ...this.snapshot.casts].sort((a, b) => b.ts - a.ts).slice(0, MAX_CASTS) : this.snapshot.casts;
    const actions = acts.length ? [...acts, ...this.snapshot.actions].sort((a, b) => b.ts - a.ts).slice(0, MAX_ACTIONS) : this.snapshot.actions;
    this.emit({ actions, casts, removed, since: casts.length ? casts[casts.length - 1].ts : undefined });
  }
}

const hoses = new Map<Network, Firehose>();
function hose(network: Network) {
  let h = hoses.get(network);
  if (!h) hoses.set(network, (h = new Firehose(network)));
  return h;
}

export function useFirehose(network: Network): FirehoseSnapshot {
  const h = hose(network);
  return useSyncExternalStore(h.subscribe, () => h.snapshot);
}


// Called only after exact dual-node removal confirmation.
export function recordConfirmedCastRemoval(
  fid: string,
  hash: string
): void {
  hose('hypersnap').confirmRemoval(fid, hash);
}
