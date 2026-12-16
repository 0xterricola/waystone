import {
  parseTravelerProfile,
  type TravelerProfile
} from '../tavern/travelerProfile';

import type { PlayerIdentity } from '../auth/identity';

import { createProfileCardCache } from './profileCardCache';
export type Network = 'farcaster' | 'hypersnap';

// Public Hypersnap nodes; the one in use can be switched in About (saved in this browser).
export const HYPERSNAP_NODES = ['https://haatz.quilibrium.com', 'https://hypersnap.rainonmeproductions.com', 'https://hypersnap.imgnai.com'];
const NODE_KEY = 'tabbycats:hypersnap-node';

function chosenHypersnapNode(): string {
  try {
    const saved = localStorage.getItem(NODE_KEY);
    if (saved && HYPERSNAP_NODES.includes(saved)) return saved;
  } catch {
    /* storage unavailable */
  }
  return HYPERSNAP_NODES[0];
}

/** Switch Hypersnap nodes; reloads so every feed refetches from the new one. */
export function switchHypersnapNode(url: string) {
  if (!HYPERSNAP_NODES.includes(url)) return;
  try {
    localStorage.setItem(NODE_KEY, url);
  } catch {
    /* storage unavailable */
  }
  location.reload();
}

export const NETWORKS: Record<Network, { label: string; node: string }> = {
  farcaster: { label: 'Farcaster', node: 'https://snap.farcaster.xyz:3381' },
  hypersnap: { label: 'Hypersnap', node: chosenHypersnapNode() },
};

// If the chosen Hypersnap node doesn't answer, quietly use the first one that does.
// Hypersnap reads wait for this check, so feeds never sit on a dead node.
const hypersnapReady: Promise<void> = (async () => {
  const preferred = NETWORKS.hypersnap.node;
  const alive = async (url: string) => {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 5000);
    try {
      return (await fetch(`${url}/v1/info`, { signal: ctrl.signal })).ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timer);
    }
  };
  if (await alive(preferred)) return;
  for (const url of HYPERSNAP_NODES.filter((u) => u !== preferred)) {
    if (await alive(url)) {
      NETWORKS.hypersnap.node = url;
      return;
    }
  }
})();

/** Resolves once the Hypersnap node in use has been checked (and swapped if it was down). */
export const hypersnapNodeReady = () => hypersnapReady;

// Farcaster's public nodes. A node can answer every request yet fall behind on one shard (snap did
// on 8 Dec 2026: ~5 hours stuck on shard 2 while crackle kept going), and then half the network's new
// casts quietly go missing. So compare their block heights: stay on snap unless it's more than about a
// minute behind the best of them, else read from whichever is furthest along. Rechecked every 5 min.
export const FARCASTER_NODES = ['https://snap.farcaster.xyz:3381', 'https://crackle.farcaster.xyz:3381', 'https://rho.farcaster.xyz:3381'];
const BEHIND = 60; // blocks (about a minute)
async function pickFarcasterNode() {
  const heights = await Promise.all(
    FARCASTER_NODES.map(async (url) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 3000);
      try {
        const d = await (await fetch(`${url}/v1/info`, { signal: ctrl.signal })).json();
        const m = new Map<number, number>();
        for (const s of d?.shardInfos ?? []) if (Number.isFinite(Number(s?.shardId)) && Number.isFinite(Number(s?.maxHeight))) m.set(Number(s.shardId), Number(s.maxHeight));
        return m.size ? m : null;
      } catch {
        return null;
      } finally {
        clearTimeout(timer);
      }
    }),
  );
  const best = new Map<number, number>();
  for (const h of heights) for (const [s, n] of h ?? []) best.set(s, Math.max(best.get(s) ?? 0, n));
  // How far each node trails the best on its worst shard (a shard it doesn't report counts as far behind)
  const lag = heights.map((h) => (h ? Math.max(0, ...[...best].map(([s, n]) => n - (h.get(s) ?? 0))) : Infinity));
  const current = FARCASTER_NODES.indexOf(NETWORKS.farcaster.node);
  if (lag[0] <= BEHIND) NETWORKS.farcaster.node = FARCASTER_NODES[0];
  else if (lag[current] > BEHIND) {
    const i = lag.indexOf(Math.min(...lag));
    if (Number.isFinite(lag[i])) NETWORKS.farcaster.node = FARCASTER_NODES[i];
  }
}
const farcasterReady: Promise<void> = pickFarcasterNode();
if (typeof window !== 'undefined') setInterval(() => document.visibilityState === 'visible' && pickFarcasterNode(), 5 * 60_000);

const FC_EPOCH = 1609459200; // Farcaster timestamps count seconds from 2021-01-01

export interface CastId {
  fid: number;
  hash: string;
}

export interface Cast {
  network: Network;
  hash: string;
  fid: number;
  ts: number; // ms
  text: string;
  mentions: number[];
  mentionsPositions: number[];
  embeds: { url?: string; castId?: CastId }[];
  parent?: CastId;
  parentUrl?: string;
  on?: Network[]; // networks this cast was seen on (set when feeds merge both networks)
  signer?: string; // the posting key that signed it (tells which kind of app wrote it)
  markdown?: boolean; // formatVersion 1: the text is markdown (Farcaster Articles)
  chain?: { index: number; count: number; root?: CastId }; // one part of an article split over several casts
}

export interface Profile {
  fid: number;
  username?: string;
  display?: string;
  pfp?: string;
  bio?: string;
}

// Hypersnap nodes send account ids over 2^32 (accounts made on Hypersnap) as strings, e.g.
// "fid": "4294967354". Read them as numbers so those accounts' casts, likes and follows aren't
// thrown away by the checks below (they were, before this).
const ID_KEYS = new Set(['fid', 'targetFid', 'requestFid']);
const asId = (v: unknown) => (typeof v === 'string' && /^\d{1,16}$/.test(v) ? Number(v) : v);
const idsAsNumbers = (key: string, value: unknown) =>
  ID_KEYS.has(key) ? asId(value) : key === 'mentions' && Array.isArray(value) ? value.map(asId) : value;

async function get<T>(
  network: Network,
  path: string,
  signal?: AbortSignal
): Promise<T> {
  signal?.throwIfAborted();
  await (network === 'hypersnap' ? hypersnapReady : farcasterReady);
  signal?.throwIfAborted();

  const ctrl = new AbortController();
  const abort = () => ctrl.abort(signal?.reason);

  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(NETWORKS[network].node + path, { signal: ctrl.signal });
    if (!res.ok) throw new Error(`Node returned ${res.status}`);
    return JSON.parse(await res.text(), idsAsNumbers) as T;
  } catch (e) {
    if (signal?.aborted) throw signal.reason;

    // A timeout reads "signal is aborted without reason": say what happened instead
    if ((e as Error)?.name === 'AbortError') throw new Error(`The ${NETWORKS[network].label} node took too long to answer. Try again in a moment.`);
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

/**
 * Hypersnap's node-reported aggregate counts.
 * Missing casts and malformed data are handled by the
 * engagement response parser, never converted to zero.
 */
export async function getCastCountPayload(
  hash: string,
  signal?: AbortSignal
): Promise<unknown> {
  if (!/^0x[0-9a-f]{40}$/i.test(hash)) {
    throw new Error('Invalid engagement target hash');
  }

  return limited(
    () => get<unknown>(
      'hypersnap',
      `/v2/farcaster/casts?casts=${encodeURIComponent(hash.toLowerCase())}`,
      signal
    ),
    signal
  );
}

// Shared concurrency limit so a big Following column doesn't flood the node.
const MAX_ACTIVE = 8;
let active = 0;
const waiting: (() => void)[] = [];
function limited<T>(
  fn: () => Promise<T>,
  signal?: AbortSignal
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason);
      return;
    }

    const cancelQueued = () => {
      const index = waiting.indexOf(run);

      if (index >= 0) {
        waiting.splice(index, 1);
        reject(signal?.reason);
      }
    };

    const run = () => {
      signal?.removeEventListener('abort', cancelQueued);

      active++;

      Promise.resolve()
        .then(() => {
          signal?.throwIfAborted();
          return fn();
        })
        .then(resolve, reject)
        .finally(() => {
          active--;
          waiting.shift()?.();
        });
    };

    if (active < MAX_ACTIVE) {
      run();
    } else {
      waiting.push(run);

      signal?.addEventListener(
        'abort',
        cancelQueued,
        { once: true }
      );
    }
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function toCast(network: Network, msg: any): Cast | null {
  // Everything here comes from strangers via a node: check every field's shape before using it.
  const data = msg?.data;
  if (data?.type !== 'MESSAGE_TYPE_CAST_ADD' || !data.castAddBody) return null;
  const body = data.castAddBody;
  const isHash = (h: unknown): h is string => typeof h === 'string' && /^0x[0-9a-f]{40}$/i.test(h);
  const isId = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;
  const castId = (c: any): CastId | undefined => (c && isId(c.fid) && isHash(c.hash) ? { fid: c.fid, hash: c.hash } : undefined);
  if (!isHash(msg.hash) || !isId(data.fid) || !Number.isSafeInteger(data.timestamp)) return null;
  const ts = (FC_EPOCH + data.timestamp) * 1000;
  if (!Number.isFinite(new Date(ts).getTime())) return null;
  const text = typeof body.text === 'string' ? body.text : '';
  let mentions: number[] = Array.isArray(body.mentions) ? body.mentions : [];
  let mentionsPositions: number[] = Array.isArray(body.mentionsPositions) ? body.mentionsPositions : [];
  const textBytes = new TextEncoder().encode(text).length;
  const positionsOk =
    mentions.length === mentionsPositions.length &&
    mentions.every(isId) &&
    mentionsPositions.every((p, i) => Number.isSafeInteger(p) && p >= 0 && p <= textBytes && (i === 0 || p >= mentionsPositions[i - 1]));
  if (!positionsOk) mentions = mentionsPositions = []; // malformed mentions: show the plain text
  const embeds = (Array.isArray(body.embeds) ? body.embeds : [])
    .map((e: any) => (e?.castId ? (castId(e.castId) ? { castId: castId(e.castId) } : null) : typeof e?.url === 'string' && /^https?:\/\//i.test(e.url) ? { url: e.url } : null)) // links only: no javascript: or data: URLs
    .filter(Boolean) as Cast['embeds'];
  return {
    network,
    hash: msg.hash,
    signer: typeof msg.signer === 'string' ? msg.signer : undefined,
    fid: data.fid,
    ts,
    text,
    mentions,
    mentionsPositions,
    embeds,
    parent: castId(body.parentCastId),
    parentUrl: typeof body.parentUrl === 'string' ? body.parentUrl : undefined,
    markdown: body.formatVersion === 1 || undefined,
    chain: chainOf(body.chain, castId),
  };
}

// An article's part: {index, count} on the first cast, plus {root} on the others
function chainOf(c: any, castId: (c: any) => CastId | undefined): Cast['chain'] {
  const ok = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;
  if (!c || !ok(c.index) || !ok(c.count) || c.count < 1 || c.count > 100 || c.index >= c.count) return undefined;
  const root = castId(c.root);
  if (c.index > 0 && !root) return undefined;
  return { index: c.index, count: c.count, ...(root ? { root } : {}) };
}

export async function getCastsByFid(
  network: Network,
  fid: number,
  pageSize: number,
  signal?: AbortSignal
): Promise<Cast[]> {
  const d = await limited(
    () => get<{ messages: unknown[] }>(
      network,
      `/v1/castsByFid?fid=${fid}&pageSize=${pageSize}&reverse=true`,
      signal
    ),
    signal
  );

  signal?.throwIfAborted();

  return (Array.isArray(d.messages) ? d.messages : [])
    .slice(0, pageSize)
    .map(m => toCast(network, m))
    .filter((c): c is Cast => !!c);
}

/** When an account cast, liked or recast since `since` (ms), and with which key: newest pages first,
 *  a few pages at most. Used to tell which days a TabbyCats key was used. */
export async function signedSince(network: Network, fid: number, since: number): Promise<{ signer: string; ts: number }[]> {
  const out: { signer: string; ts: number }[] = [];
  const paths = [`/v1/castsByFid?fid=${fid}`, `/v1/reactionsByFid?fid=${fid}&reaction_type=Like`, `/v1/reactionsByFid?fid=${fid}&reaction_type=Recast`];
  await Promise.all(
    paths.map(async (path) => {
      let token = '';
      for (let page = 0; page < 5; page++) {
        const d = await limited(() =>
          get<{ messages?: { signer?: string; data?: { timestamp?: number } }[]; nextPageToken?: string }>(
            network,
            `${path}&pageSize=100&reverse=true${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`,
          ),
        );
        const msgs = (d.messages ?? []).flatMap((m) =>
          m.signer && typeof m.data?.timestamp === 'number' ? [{ signer: m.signer.toLowerCase(), ts: (m.data.timestamp + FC_EPOCH) * 1000 }] : [],
        );
        out.push(...msgs);
        token = d.nextPageToken ?? '';
        if (!token || !msgs.length || msgs[msgs.length - 1].ts < since) break;
      }
    }),
  );
  return out;
}

/** Is this key an active posting key for the account on that network? */
export async function keyActive(network: Network, fid: number, signer: string): Promise<boolean> {
  try {
    const d = await get<{ signer?: { key?: string } }>(network, `/v1/signer?fid=${fid}&signer=${signer}`);
    return d.signer?.key?.toLowerCase() === signer.toLowerCase();
  } catch {
    return false; // not found, or the node is unreachable: don't offer
  }
}

/** Does `fid` follow `target` on this network? */
export async function follows(network: Network, fid: number, target: number): Promise<boolean> {
  try {
    const d = await get<{ data?: { type?: string } }>(network, `/v1/linkById?fid=${fid}&target_fid=${target}&link_type=follow`);
    return d.data?.type === 'MESSAGE_TYPE_LINK_ADD';
  } catch {
    return false; // not found
  }
}

/** Replies to a cast, newest first. */
export async function getReplies(network: Network, c: CastId, pageSize = 50): Promise<Cast[]> {
  const d = await limited(() =>
    get<{ messages: unknown[] }>(network, `/v1/castsByParent?fid=${c.fid}&hash=${c.hash}&pageSize=${pageSize}&reverse=true`),
  );
  return (d.messages ?? []).map((m) => toCast(network, m)).filter((x): x is Cast => !!x);
}

/** Casts that @mention an account, newest first. */
export async function getMentions(network: Network, fid: number, pageSize = 40): Promise<Cast[]> {
  const d = await limited(() => get<{ messages: unknown[] }>(network, `/v1/castsByMention?fid=${fid}&pageSize=${pageSize}&reverse=true`));
  return (d.messages ?? []).map((m) => toCast(network, m)).filter((x): x is Cast => !!x);
}

/** Past casts mentioning `q`, newest first, from Hypersnap's search (the same one Quilcast uses).
 *  Search results are fetched again as real casts, so they carry signatures like everything else. */
export async function searchCasts(q: string, limit = 25): Promise<Cast[]> {
  const d = await limited(() =>
    get<{ result?: { casts?: unknown[] }; casts?: unknown[] }>('hypersnap', `/v2/farcaster/cast/search?q=${encodeURIComponent(q)}&limit=${limit}&sort_type=desc_chronological`),
  );
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const hits = ((d.result?.casts ?? d.casts ?? []) as any[]).filter((c) => okId(c?.author?.fid) && typeof c?.hash === 'string');
  const casts = await Promise.all(hits.map((c) => getCast('hypersnap', { fid: c.author.fid, hash: c.hash }).catch(() => null)));
  return casts.filter((c): c is Cast => !!c);
}

/** Replies, mentions and quotes aimed at an account, newest first, from the Hypersnap node's notifications
 *  (it covers all of the account's casts, not just the latest few). Ids only; load the casts yourself. */
export async function getNotificationIds(fid: number, pages = 4): Promise<{ fid: number; hash: string }[]> {
  // Likes fill most of the list (an active account's 100 can be two hours), so page back a few times to reach
  // the replies, mentions and quotes from the last day or so
  const out: { fid: number; hash: string }[] = [];
  let cursor = '';
  for (let i = 0; i < pages; i++) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const d = await limited(() => get<{ notifications?: any[]; next?: { cursor?: string } }>('hypersnap', `/v2/farcaster/notifications?fid=${fid}&limit=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`));
    for (const n of d.notifications ?? [])
      if (['reply', 'mention', 'quote'].includes(n?.type) && okId(n?.cast?.author?.fid) && typeof n?.cast?.hash === 'string')
        out.push({ fid: Number(n.cast.author.fid), hash: n.cast.hash.startsWith('0x') ? n.cast.hash : `0x${n.cast.hash}` });
    cursor = typeof d.next?.cursor === 'string' ? d.next.cursor : '';
    if (!cursor || !(d.notifications ?? []).length) break;
  }
  return out;
}

export interface ProfileCard {
  bio: string;
  followers: number | null;
  following: number | null;
}
const cards = createProfileCardCache<ProfileCard>(
  async fid => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const d = await get<{ users?: any[] }>(
      'hypersnap',
      `/v2/farcaster/user/bulk?fids=${fid}`
    );

    if (!Array.isArray(d.users)) return null;

    const matches = d.users.filter(
      user => asId(user?.fid) === fid
    );

    if (matches.length !== 1) return null;

    const u = matches[0];

    const n = (value: unknown): number | null =>
      typeof value === 'number' &&
      Number.isSafeInteger(value) &&
      value >= 0
        ? value
        : null;

    return Object.freeze({
      bio: typeof u.profile?.bio?.text === 'string'
        ? u.profile.bio.text.slice(0, 400)
        : '',
      followers: n(u.follower_count),
      following: n(u.following_count)
    });
  }
);

/** Expiring profile statistics from the Hypersnap v2 API. */
export function getProfileCard(
  fid: number
): Promise<ProfileCard | null> {
  return cards.read(fid);
}

export function subscribeProfileCardInvalidation(
  fid: number,
  callback: () => void
): () => void {
  return cards.subscribe(fid, callback);
}

export function invalidateHypersnapProfileCards(
  actor: string,
  target: string
): void {
  cards.invalidate(actor, target);
}

/** Who quoted a cast (accounts only), from Hypersnap's v2 API. */
export async function getQuoters(hash: string): Promise<number[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const d = await limited(() => get<{ casts?: any[]; result?: { casts?: any[] } }>('hypersnap', `/v2/farcaster/cast/quotes?identifier=${hash}&type=hash&limit=100`));
  return (d.casts ?? d.result?.casts ?? []).map((c) => c?.author?.fid).filter(okId);
}

export async function getCast(network: Network, c: CastId): Promise<Cast | null> {
  const d = await limited(() => get<unknown>(network, `/v1/castById?fid=${c.fid}&hash=${c.hash}`)).catch(() => null);
  return d ? toCast(network, d) : null;
}

const okId = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) > 0;

/** Likes and recasts on a cast (who, which, when). */
export async function getReactions(network: Network, c: CastId): Promise<{ kind: 'like' | 'recast'; fid: number; ts: number }[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const d = await limited(() => get<{ messages: any[] }>(network, `/v1/reactionsByCast?target_fid=${c.fid}&target_hash=${c.hash}&pageSize=100&reverse=true`));
  return (d.messages ?? []).flatMap((m) => {
    const t = m?.data?.reactionBody?.type;
    const kind = t === 'REACTION_TYPE_LIKE' ? 'like' : t === 'REACTION_TYPE_RECAST' ? 'recast' : null;
    return kind && okId(m.data.fid) && Number.isSafeInteger(m.data.timestamp) ? [{ kind, fid: m.data.fid, ts: (FC_EPOCH + m.data.timestamp) * 1000 }] : [];
  });
}

/** Newest followers of an account. */
export async function getFollowers(network: Network, fid: number, pageSize = 40): Promise<{ fid: number; ts: number }[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const d = await limited(() => get<{ messages: any[] }>(network, `/v1/linksByTargetFid?target_fid=${fid}&link_type=follow&pageSize=${pageSize}&reverse=true`));
  return (d.messages ?? []).flatMap((m) =>
    okId(m?.data?.fid) && Number.isSafeInteger(m.data.timestamp) ? [{ fid: m.data.fid, ts: (FC_EPOCH + m.data.timestamp) * 1000 }] : [],
  );
}

// Casts posted in a channel (identified by its parent URL), newest first
export async function getCastsByChannel(network: Network, url: string, pageSize: number): Promise<Cast[]> {
  const d = await limited(() =>
    get<{ messages: unknown[] }>(network, `/v1/castsByParent?url=${encodeURIComponent(url)}&pageSize=${pageSize}&reverse=true`),
  );
  return (d.messages ?? []).map((m) => toCast(network, m)).filter((c): c is Cast => !!c);
}

/** Who wrote a cast, from its hash alone (Hypersnap's API has casts from both networks). */
export async function castAuthor(hash: string): Promise<number | null> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const d = await get<{ cast?: any }>('hypersnap', `/v2/farcaster/cast?identifier=0x${hash.replace(/^0x/, '')}&type=hash`).catch(() => null);
  const fid = Number(d?.cast?.author?.fid);
  return Number.isSafeInteger(fid) && fid > 0 ? fid : null;
}

/** Whose casts someone liked lately (one page of their likes): fids, most-liked first. */
export async function getRecentlyLiked(network: Network, fid: number, pageSize = 150): Promise<number[]> {
  const d = await limited(() =>
    get<{ messages?: { data: { reactionBody?: { targetCastId?: { fid: number } } } }[] }>(network, `/v1/reactionsByFid?fid=${fid}&reaction_type=Like&pageSize=${pageSize}&reverse=true`),
  );
  const counts = new Map<number, number>();
  for (const m of d.messages ?? []) {
    const target = m.data.reactionBody?.targetCastId?.fid;
    if (target && target !== fid) counts.set(target, (counts.get(target) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).map(([f]) => f);
}

/** Accounts matching a name, from Hypersnap's user search (which covers both networks): usernames by
 *  prefix, best matches and most-followed first. Accounts made on Hypersnap have no @username and
 *  are matched by display name (a few are kept even when further down the list). */
export async function searchAccounts(q: string): Promise<{ fid: number; username?: string; display?: string; pfp?: string }[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const d = await get<{ users?: any[]; result?: { users?: any[] } }>('hypersnap', `/v2/farcaster/user/search?q=${encodeURIComponent(q)}&limit=50`);
  const all = (d.users ?? d.result?.users ?? [])
    .map((u) => ({
      fid: Number(u?.fid),
      username: typeof u?.username === 'string' && !u.username.startsWith('fid:') ? u.username : undefined,
      display: typeof u?.display_name === 'string' ? u.display_name : undefined,
      pfp: typeof u?.pfp_url === 'string' ? u.pfp_url : undefined,
    }))
    .filter((u) => Number.isSafeInteger(u.fid) && u.fid > 0);
  return [...all.filter((u) => u.username).slice(0, 8), ...all.filter((u) => !u.username).slice(0, 3)];
}

export async function resolveHandle(network: Network, handle: string): Promise<number> {
  const name = handle.trim().replace(/^@/, '').toLowerCase();
  if (!name) throw new Error('Enter a handle');
  if (/^\d+$/.test(name)) return Number(name);
  try {
    const d = await get<{ fid: number }>(network, `/v1/userNameProofByName?name=${encodeURIComponent(name)}`);
    if (!d.fid) throw new Error();
    return d.fid;
  } catch {
    throw new Error(`Couldn't find @${name}`);
  }
}

export async function getFollowing(network: Network, fid: number): Promise<number[]> {
  const fids: number[] = [];
  let token = '';
  for (let i = 0; i < 10; i++) {
    const d = await get<{ messages: { data: { linkBody: { targetFid: number } } }[]; nextPageToken?: string }>(
      network,
      `/v1/linksByFid?fid=${fid}&link_type=follow&pageSize=1000${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`,
    );
    for (const m of d.messages ?? []) if (m.data?.linkBody?.targetFid) fids.push(m.data.linkBody.targetFid);
    if (!d.nextPageToken) break;
    token = d.nextPageToken;
  }
  return [...new Set(fids)];
}

/** The accounts someone liked most over the past few weeks, most-liked first. */
export async function getMostLiked(network: Network, fid: number, n = 37, days = 28): Promise<{ fid: number; likes: number }[]> {
  const since = Date.now() - days * 86400 * 1000;
  const counts = new Map<number, number>();
  let token = '';
  for (let i = 0; i < 8; i++) {
    const d = await get<{
      messages: { data: { timestamp: number; reactionBody?: { targetCastId?: { fid: number } } } }[];
      nextPageToken?: string;
    }>(network, `/v1/reactionsByFid?fid=${fid}&reaction_type=Like&pageSize=1000&reverse=true${token ? `&pageToken=${encodeURIComponent(token)}` : ''}`);
    let older = false;
    for (const m of d.messages ?? []) {
      if ((FC_EPOCH + m.data.timestamp) * 1000 < since) {
        older = true;
        continue;
      }
      const target = m.data.reactionBody?.targetCastId?.fid;
      if (target && target !== fid) counts.set(target, (counts.get(target) ?? 0) + 1);
    }
    if (older || !d.nextPageToken) break;
    token = d.nextPageToken;
  }
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, n).map(([f, likes]) => ({ fid: f, likes }));
}

/**
 * Strict network-scoped metadata for authenticated
 * Tavern participants. Never use feed profile fallback.
 */
export async function getTravelerProfile(
  account: PlayerIdentity,
  signal: AbortSignal
): Promise<TravelerProfile | null> {
  const fid = Number(account.fid);

  if (
    !Number.isSafeInteger(fid) ||
    fid <= 0 ||
    String(fid) !== account.fid ||
    (
      account.network !== 'farcaster' &&
      account.network !== 'hypersnap'
    )
  ) return null;

  const payload = await get<unknown>(
    account.network,
    `/v1/userDataByFid?fid=${account.fid}`,
    signal
  );

  signal.throwIfAborted();

  return parseTravelerProfile(account, payload);
}

const profiles = new Map<string, Profile>();
const profileRequests = new Map<string, Promise<Profile>>();

/** Every profile loaded so far on this page (used for @mention suggestions). */
export const loadedProfiles = (): Profile[] => [...profiles.values()];

export function peekProfile(network: Network, fid: number): Profile | undefined {
  return profiles.get(`${network}:${fid}`) ?? (fid < 2 ** 32 ? profiles.get(`${network === 'farcaster' ? 'hypersnap' : 'farcaster'}:${fid}`) : undefined);
}

export function getProfile(network: Network, fid: number): Promise<Profile> {
  const key = `${network}:${fid}`;
  let req = profileRequests.get(key);
  if (req) return req;
  // Accounts from before the split have the same profile on both networks: one lookup serves both
  // (unless it came back empty, then look it up here too)
  const other = fid < 2 ** 32 ? profileRequests.get(`${network === 'farcaster' ? 'hypersnap' : 'farcaster'}:${fid}`) : undefined;
  req = other
    ? other.then((p) => (p.username || p.display || p.pfp ? (profiles.set(key, p), p) : fetchProfile(network, fid, key)))
    : fetchProfile(network, fid, key);
  profileRequests.set(key, req);
  return req;
}

function fetchProfile(network: Network, fid: number, key: string): Promise<Profile> {
  type UserData = { messages: { data: { userDataBody: { type: string; value: string } } }[] };
  // If Farcaster's node can't be reached (some networks block its port), Hypersnap's node has
  // the same profile for accounts from before the split.
  return limited(() =>
    get<UserData>(network, `/v1/userDataByFid?fid=${fid}`).catch((e) =>
      network === 'farcaster' && fid < 2 ** 32 ? get<UserData>('hypersnap', `/v1/userDataByFid?fid=${fid}`) : Promise.reject(e),
    ),
  )
    .then((d) => {
      const p: Profile = { fid };
      for (const m of d.messages ?? []) {
        const { type, value } = m.data.userDataBody;
        if (type === 'USER_DATA_TYPE_USERNAME') p.username = value;
        else if (type === 'USER_DATA_TYPE_DISPLAY') p.display = value;
        else if (type === 'USER_DATA_TYPE_PFP') p.pfp = value;
        else if (
          type === 'USER_DATA_TYPE_BIO' &&
          typeof value === 'string'
        ) p.bio = value.slice(0, 400);
      }
      profiles.set(key, p);
      return p;
    })
    .catch(() => {
      profileRequests.delete(key); // try again next time
      return { fid };
    });
}

export async function getShardHeads(network: Network): Promise<{ shard: number; height: number }[]> {
  const d = await get<{ shardInfos: { shardId: number; maxHeight: number }[] }>(network, '/v1/info');
  return d.shardInfos.filter((s) => s.shardId !== 0).map((s) => ({ shard: s.shardId, height: s.maxHeight }));
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getEvents(network: Network, shard: number, fromId: number): Promise<any[]> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const d = await get<{ events?: any[] }>(
    network,
    `/v1/events?from_event_id=${fromId}&shard_index=${shard}&pageSize=1000`,
  );
  return d.events ?? [];
}
