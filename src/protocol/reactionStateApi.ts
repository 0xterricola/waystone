import { identityId } from '../auth/identity';
import type { ReactionKind } from './reactionMessage';
import { readRegistryResponse } from '../auth/hypersnapRegistry';

const NODE_PAIRS = Object.freeze({
  hypersnap: Object.freeze([
    'https://haatz.quilibrium.com',
    'https://hypersnap.imgnai.com'
  ] as const),

  farcaster: Object.freeze([
    'https://snap.farcaster.xyz:3381',
    'https://crackle.farcaster.xyz:3381'
  ] as const)
});

type StateNetwork = keyof typeof NODE_PAIRS;

const NOT_FOUND_DETAIL =
  'status: NotFound, message: "cast not found", details: [], metadata: MetadataMap { headers: {} }';

export interface ReactionTarget {
  readonly fid: string;
  readonly hash: string;
}

export type LikeState =
  | { readonly liked: false }
  | {
      readonly liked: true;
      readonly hash: string;
      readonly signer: string;
      readonly timestamp: number;
    };

export interface ExpectedOriginalCast {
  readonly fid: string;
  readonly hash: string;
  readonly signer: string;
  readonly timestamp: number;
  readonly text: string;
}

export interface ExpectedCastRemoval {
  readonly fid: string;
  readonly hash: string;
  readonly signer: string;
  readonly timestamp: number;
  readonly target: ReactionTarget;
}

export interface ExpectedReply {
  readonly fid: string;
  readonly hash: string;
  readonly signer: string;
  readonly timestamp: number;
  readonly parent: ReactionTarget;
  readonly text: string;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' ||
      Array.isArray(value)) {
    throw new Error('Invalid reaction response');
  }

  return value as Record<string, unknown>;
}

function fid(value: unknown): string {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) {
      throw new Error('Unsafe numeric FID');
    }

    value = String(value);
  }

  if (typeof value !== 'string') {
    throw new Error('Invalid reaction FID');
  }

  identityId({ network: 'hypersnap', fid: value });

  return value;
}

function hex(value: unknown, bytes: number): string {
  if (
    typeof value !== 'string' ||
    !new RegExp(
      `^0x[0-9a-fA-F]{${bytes * 2}}$`
    ).test(value)
  ) {
    throw new Error('Invalid reaction hexadecimal value');
  }

  return value.toLowerCase();
}

function targetSnapshot(
  target: ReactionTarget
): ReactionTarget {
  return {
    fid: fid(target.fid),
    hash: hex(target.hash, 20)
  };
}

export function parseReactionTarget(
  payload: unknown,
  expected: ReactionTarget
): void {
  const message = object(payload);
  const data = object(message.data);

  if (
    data.type !== 'MESSAGE_TYPE_CAST_ADD' ||
    data.network !== 'FARCASTER_NETWORK_MAINNET' ||
    fid(data.fid) !== expected.fid ||
    hex(message.hash, 20) !== expected.hash
  ) {
    throw new Error('Reaction target mismatch');
  }
}

export function parseConfirmedReply(
  payload: unknown,
  expected: ExpectedReply
): void {
  const message = object(payload);
  const data = object(message.data);
  const body = object(data.castAddBody);
  const parent = object(body.parentCastId);

  if (
    data.type !== 'MESSAGE_TYPE_CAST_ADD' ||
    data.network !== 'FARCASTER_NETWORK_MAINNET' ||
    fid(data.fid) !== expected.fid ||
    hex(message.hash, 20) !== expected.hash ||
    hex(message.signer, 32) !== expected.signer ||
    message.hashScheme !== 'HASH_SCHEME_BLAKE3' ||
    message.signatureScheme !== 'SIGNATURE_SCHEME_ED25519' ||
    data.timestamp !== expected.timestamp ||
    fid(parent.fid) !== expected.parent.fid ||
    hex(parent.hash, 20) !== expected.parent.hash ||
    body.text !== expected.text ||
    (body.parentUrl !== undefined && body.parentUrl !== null) ||
    (body.type !== undefined && body.type !== 'CAST') ||
    (body.formatVersion !== undefined && body.formatVersion !== 0) ||
    (body.chain !== undefined && body.chain !== null)
  ) {
    throw new Error('Reply confirmation mismatch');
  }

  for (const field of [
    'mentions',
    'mentionsPositions',
    'embeds',
    'embedsDeprecated'
  ]) {
    const value = body[field];

    if (value !== undefined &&
        (!Array.isArray(value) || value.length !== 0)) {
      throw new Error('Unexpected reply metadata');
    }
  }
}

export function parseConfirmedOriginalCast(
  payload: unknown,
  expected: ExpectedOriginalCast
): void {
  const message = object(payload);
  const data = object(message.data);
  const body = object(data.castAddBody);

  if (
    data.type !== 'MESSAGE_TYPE_CAST_ADD' ||
    data.network !== 'FARCASTER_NETWORK_MAINNET' ||
    fid(data.fid) !== expected.fid ||
    hex(message.hash, 20) !== expected.hash ||
    hex(message.signer, 32) !== expected.signer ||
    message.hashScheme !== 'HASH_SCHEME_BLAKE3' ||
    message.signatureScheme !== 'SIGNATURE_SCHEME_ED25519' ||
    data.timestamp !== expected.timestamp ||
    body.text !== expected.text ||
    (body.parentCastId !== undefined && body.parentCastId !== null) ||
    (body.parentUrl !== undefined && body.parentUrl !== null) ||
    (body.type !== undefined && body.type !== 'CAST') ||
    (body.formatVersion !== undefined && body.formatVersion !== 0) ||
    (body.chain !== undefined && body.chain !== null)
  ) {
    throw new Error('Original cast confirmation mismatch');
  }

  for (const field of [
    'mentions', 'mentionsPositions',
    'embeds', 'embedsDeprecated'
  ]) {
    const value = body[field];

    if (value !== undefined &&
        (!Array.isArray(value) || value.length !== 0)) {
      throw new Error('Unexpected original cast metadata');
    }
  }
}

function removalTargetHash(value: unknown): string {
  // Production CAST_REMOVE bodies use canonical base64.
  if (typeof value !== 'string' ||
      !/^[A-Za-z0-9+/]{27}=$/.test(value)) {
    throw new Error('Invalid removal target encoding');
  }

  const binary = atob(value);

  if (binary.length !== 20 || btoa(binary) !== value) {
    throw new Error('Noncanonical removal target encoding');
  }

  return '0x' + Array.from(
    binary,
    byte => byte.charCodeAt(0).toString(16).padStart(2, '0')
  ).join('');
}

export function parseConfirmedCastRemoval(
  payload: unknown,
  expected: ExpectedCastRemoval
): void {
  const message = object(payload);
  const data = object(message.data);
  const body = object(data.castRemoveBody);

  if (
    data.type !== 'MESSAGE_TYPE_CAST_REMOVE' ||
    data.network !== 'FARCASTER_NETWORK_MAINNET' ||
    fid(data.fid) !== expected.fid ||
    expected.target.fid !== expected.fid ||
    hex(message.hash, 20) !== expected.hash ||
    hex(message.signer, 32) !== expected.signer ||
    message.hashScheme !== 'HASH_SCHEME_BLAKE3' ||
    message.signatureScheme !== 'SIGNATURE_SCHEME_ED25519' ||
    data.timestamp !== expected.timestamp ||
    removalTargetHash(body.targetHash) !== expected.target.hash
  ) {
    throw new Error('Cast removal confirmation mismatch');
  }
}

export function parseActiveReaction(
  payload: unknown,
  actor: string,
  expected: ReactionTarget,
  kind: ReactionKind
): LikeState {
  if (kind !== 'like' && kind !== 'recast') {
    throw new Error('Invalid reaction kind');
  }

  const message = object(payload);
  const data = object(message.data);
  const body = object(data.reactionBody);
  const target = object(body.targetCastId);

  if (
    data.type !== 'MESSAGE_TYPE_REACTION_ADD' ||
    data.network !== 'FARCASTER_NETWORK_MAINNET' ||
    fid(data.fid) !== actor ||
    body.type !== (
      kind === 'like'
        ? 'REACTION_TYPE_LIKE'
        : 'REACTION_TYPE_RECAST'
    ) ||
    fid(target.fid) !== expected.fid ||
    hex(target.hash, 20) !== expected.hash ||
    body.targetUrl !== undefined ||
    message.hashScheme !== 'HASH_SCHEME_BLAKE3' ||
    message.signatureScheme !== 'SIGNATURE_SCHEME_ED25519'
  ) {
    throw new Error('Active reaction mismatch');
  }

  const timestamp = data.timestamp;

  if (
    typeof timestamp !== 'number' ||
    !Number.isInteger(timestamp) ||
    timestamp <= 0 ||
    timestamp > 4294967295
  ) {
    throw new Error('Invalid reaction timestamp');
  }

  return {
    liked: true,
    hash: hex(message.hash, 20),
    signer: hex(message.signer, 32),
    timestamp
  };
}

export function parseActiveLike(
  payload: unknown,
  actor: string,
  expected: ReactionTarget
): LikeState {
  return parseActiveReaction(
    payload, actor, expected, 'like'
  );
}

export function requireLikeAgreement(
  left: LikeState,
  right: LikeState
): LikeState {
  if (!left.liked && !right.liked) {
    return { liked: false };
  }

  if (
    left.liked &&
    right.liked &&
    left.hash === right.hash &&
    left.signer === right.signer &&
    left.timestamp === right.timestamp
  ) {
    return { ...left };
  }

  throw new Error('Conflicting reaction state');
}

export type FollowState =
  | { readonly following: false }
  | {
      readonly following: true;
      readonly hash: string;
      readonly signer: string;
      readonly timestamp: number;
      readonly displayTimestamp: number | null;
      readonly signature: string;
    };

function followFid(
  value: unknown,
  allowNumber = false
): string {
  if (allowNumber && typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new Error('Invalid relationship FID');
    }

    value = String(value);
  }

  if (typeof value !== 'string' ||
      !/^[1-9][0-9]{0,19}$/.test(value) ||
      BigInt(value) > 18446744073709551615n) {
    throw new Error('Invalid relationship FID');
  }

  return value;
}

function followRecord(
  value: unknown
): Record<string, unknown> {
  if (!value || typeof value !== 'object' ||
      Array.isArray(value)) {
    throw new Error('Invalid relationship response');
  }

  return value as Record<string, unknown>;
}

function followHex(
  value: unknown,
  size: number
): string {
  if (typeof value !== 'string' ||
      !new RegExp(
        `^0x[0-9a-f]{${size * 2}}$`, 'i'
      ).test(value)) {
    throw new Error('Invalid relationship message bytes');
  }

  return value.toLowerCase();
}

function followTimestamp(
  value: unknown,
  allowZero = false
): number {
  if (typeof value !== 'number' ||
      !Number.isInteger(value) ||
      value < (allowZero ? 0 : 1) ||
      value > 4294967295) {
    throw new Error('Invalid relationship timestamp');
  }

  return value;
}

export function parseActiveFollow(
  payload: unknown,
  actor: string,
  target: string
): FollowState {
  const account = followFid(actor);
  const targetFid = followFid(target);

  const message = followRecord(payload);
  const data = followRecord(message.data);
  const body = followRecord(data.linkBody);

  if (
    data.type !== 'MESSAGE_TYPE_LINK_ADD' ||
    data.network !== 'FARCASTER_NETWORK_MAINNET' ||
    followFid(data.fid, true) !== account ||
    body.type !== 'follow' ||
    followFid(body.targetFid, true) !== targetFid ||
    message.hashScheme !== 'HASH_SCHEME_BLAKE3' ||
    message.signatureScheme !== 'SIGNATURE_SCHEME_ED25519'
  ) {
    throw new Error('Relationship message mismatch');
  }

  const signature = message.signature;

  // Canonical base64 representation of a 64-byte signature.
  // This validates representation, not signature authenticity.
  if (typeof signature !== 'string' ||
      !/^[A-Za-z0-9+/]{85}[AQgw]==$/.test(signature)) {
    throw new Error('Invalid relationship signature');
  }

  return Object.freeze({
    following: true as const,
    hash: followHex(message.hash, 20),
    signer: followHex(message.signer, 32),
    timestamp: followTimestamp(data.timestamp),
    displayTimestamp: body.displayTimestamp == null
      ? null
      : followTimestamp(body.displayTimestamp, true),
    signature
  });
}

export function parseFollowAbsence(
  payload: unknown
): FollowState {
  const response = followRecord(payload);

  if (
    Object.keys(response).length !== 2 ||
    response.error !== 'Failed to get link' ||
    response.error_detail !==
      'status: NotFound, message: "cast not found", details: [], metadata: MetadataMap { headers: {} }'
  ) {
    throw new Error('Unrecognized relationship absence response');
  }

  return Object.freeze({ following: false as const });
}

export function requireFollowAgreement(
  left: FollowState,
  right: FollowState
): FollowState {
  if (!left.following && !right.following) {
    return left;
  }

  if (
    left.following &&
    right.following &&
    left.hash === right.hash &&
    left.signer === right.signer &&
    left.timestamp === right.timestamp &&
    left.displayTimestamp === right.displayTimestamp &&
    left.signature === right.signature
  ) {
    return left;
  }

  throw new Error('Conflicting relationship state');
}

function createNetworkStateApi(
  network: StateNetwork,
  transport: typeof fetch
) {
  const nodes = NODE_PAIRS[network];

  async function read(
    node: typeof nodes[number],
    path: string,
    signal: AbortSignal,
    allowAbsent: boolean | 'cast' | 'link' = false
  ): Promise<unknown> {
    signal.throwIfAborted();

    const requestSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(20000)
    ]);

    const response = await transport(node + path, {
      method: 'GET',
      signal: requestSignal,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      referrerPolicy: 'no-referrer',
      headers: { Accept: 'application/json' }
    });

    if (allowAbsent === 'link') {
      if (response.status === 400) {
        const payload = await readRegistryResponse(
          response, requestSignal
        );

        requestSignal.throwIfAborted();

        parseFollowAbsence(payload);
        return null;
      }

      if (response.status !== 200) {
        void response.body?.cancel().catch(() => {});

        throw new Error(
          `Relationship lookup unavailable: HTTP ${response.status}`
        );
      }
    }

    if (allowAbsent && allowAbsent !== 'link' &&
        response.status === 400) {
      const payload = object(
        await readRegistryResponse(
          response, requestSignal
        )
      );

      requestSignal.throwIfAborted();

      if (
        payload.error === (
          allowAbsent === 'cast'
            ? 'Failed to get cast'
            : 'Failed to get reaction'
        ) &&
        typeof payload.error_detail === 'string' &&
        (network === 'farcaster'
          ? Object.keys(payload).length === 2 &&
            payload.error_detail === NOT_FOUND_DETAIL
          : payload.error_detail.startsWith(
              'status: NotFound, message: "cast not found",'
            ))
      ) {
        return null;
      }

      throw new Error('Unrecognized reaction absence response');
    }

    if (!response.ok ||
        (network === 'farcaster' && response.status !== 200)) {
      void response.body?.cancel().catch(() => {});

      throw new Error(
        `Reaction lookup unavailable: HTTP ${response.status}`
      );
    }

    const payload = object(
      await readRegistryResponse(
        response, requestSignal
      )
    );

    requestSignal.throwIfAborted();

    return payload;
  }

  async function confirmTarget(
    target: ReactionTarget,
    signal: AbortSignal
  ): Promise<void> {
    const snapshot = targetSnapshot(target);

    const path =
      `/v1/castById?fid=${snapshot.fid}` +
      `&hash=${snapshot.hash}`;

    await Promise.all(
      nodes.map(async node =>
        parseReactionTarget(
          await read(node, path, signal),
          snapshot
        )
      )
    );

    signal.throwIfAborted();
  }

  async function confirmReply(
    expected: ExpectedReply,
    signal: AbortSignal
  ): Promise<boolean> {
    signal.throwIfAborted();

    const snapshot: ExpectedReply = {
      fid: fid(expected.fid),
      hash: hex(expected.hash, 20),
      signer: hex(expected.signer, 32),
      parent: targetSnapshot(expected.parent),
      timestamp: expected.timestamp,
      text: expected.text
    };

    if (!Number.isInteger(snapshot.timestamp) ||
        snapshot.timestamp <= 0 ||
        snapshot.timestamp > 4294967295 ||
        typeof snapshot.text !== 'string') {
      throw new Error('Invalid reply confirmation intent');
    }

    const path =
      `/v1/castById?fid=${snapshot.fid}` +
      `&hash=${snapshot.hash}`;

    await Promise.all(
      nodes.map(async node =>
        parseConfirmedReply(
          await read(node, path, signal),
          snapshot
        )
      )
    );

    signal.throwIfAborted();

    return true;
  }

  async function confirmOriginalCast(
    expected: ExpectedOriginalCast,
    signal: AbortSignal
  ): Promise<boolean> {
    signal.throwIfAborted();

    const snapshot: ExpectedOriginalCast = {
      fid: fid(expected.fid),
      hash: hex(expected.hash, 20),
      signer: hex(expected.signer, 32),
      timestamp: expected.timestamp,
      text: expected.text
    };

    if (!Number.isInteger(snapshot.timestamp) ||
        snapshot.timestamp <= 0 ||
        snapshot.timestamp > 4294967295 ||
        typeof snapshot.text !== 'string') {
      throw new Error('Invalid original cast confirmation intent');
    }

    const path =
      `/v1/castById?fid=${snapshot.fid}` +
      `&hash=${snapshot.hash}`;

    await Promise.all(
      nodes.map(async node =>
        parseConfirmedOriginalCast(
          await read(node, path, signal),
          snapshot
        )
      )
    );

    signal.throwIfAborted();
    return true;
  }

  async function confirmCastRemoval(
    expected: ExpectedCastRemoval,
    signal: AbortSignal
  ): Promise<boolean> {
    signal.throwIfAborted();

    const snapshot: ExpectedCastRemoval = {
      fid: fid(expected.fid),
      hash: hex(expected.hash, 20),
      signer: hex(expected.signer, 32),
      timestamp: expected.timestamp,
      target: targetSnapshot(expected.target)
    };

    if (snapshot.target.fid !== snapshot.fid ||
        !Number.isInteger(snapshot.timestamp) ||
        snapshot.timestamp <= 0 ||
        snapshot.timestamp > 4294967295) {
      throw new Error('Invalid cast removal confirmation intent');
    }

    const historyPath =
      `/v1/castsByFid?fid=${snapshot.fid}` +
      '&pageSize=10&reverse=true';

    const targetPath =
      `/v1/castById?fid=${snapshot.target.fid}` +
      `&hash=${snapshot.target.hash}`;

    await Promise.all(
      nodes.map(async node => {
        const page = object(
          await read(node, historyPath, signal)
        );

        if (!Array.isArray(page.messages) ||
            page.messages.length > 10) {
          throw new Error('Invalid cast history response');
        }

        const matches = page.messages.filter(value =>
          object(value).hash === snapshot.hash
        );

        if (matches.length !== 1) {
          throw new Error('Exact removal message not found');
        }

        parseConfirmedCastRemoval(matches[0], snapshot);

        const target = await read(
          node, targetPath, signal, 'cast'
        );

        if (target !== null) {
          throw new Error('Removed cast remains available');
        }
      })
    );

    signal.throwIfAborted();
    return true;
  }

  async function getReaction(
    actor: string,
    target: ReactionTarget,
    kind: ReactionKind,
    signal: AbortSignal
  ): Promise<LikeState> {
    if (kind !== 'like' && kind !== 'recast') {
      throw new Error('Invalid reaction kind');
    }

    const account = fid(actor);
    const snapshot = targetSnapshot(target);

    await confirmTarget(snapshot, signal);

    const path =
      `/v1/reactionById?fid=${account}` +
      `&reaction_type=${kind === 'like' ? 'Like' : 'Recast'}` +
      `&target_fid=${snapshot.fid}` +
      `&target_hash=${snapshot.hash}`;

    const [left, right] = await Promise.all(
      nodes.map(async node => {
        const payload = await read(
          node, path, signal, true
        );

        return payload === null
          ? { liked: false } as const
          : parseActiveReaction(
              payload, account, snapshot, kind
            );
      })
    );

    signal.throwIfAborted();

    return requireLikeAgreement(left, right);
  }

  async function getFollow(
    actor: string,
    target: string,
    signal: AbortSignal
  ): Promise<FollowState> {
    signal.throwIfAborted();

    const account = followFid(actor);
    const targetFid = followFid(target);

    const path =
      `/v1/linkById?fid=${account}` +
      `&target_fid=${targetFid}&link_type=follow`;

    const [left, right] = await Promise.all(
      nodes.map(async node => {
        const payload = await read(
          node, path, signal, 'link'
        );

        return payload === null
          ? Object.freeze({ following: false as const })
          : parseActiveFollow(
              payload, account, targetFid
            );
      })
    );

    signal.throwIfAborted();

    return requireFollowAgreement(left, right);
  }

  function getLike(
    actor: string,
    target: ReactionTarget,
    signal: AbortSignal
  ): Promise<LikeState> {
    return getReaction(actor, target, 'like', signal);
  }

  return Object.freeze({
    confirmTarget,
    confirmReply,
    confirmOriginalCast,
    confirmCastRemoval,
    getReaction,
    getLike,
    getFollow
  });
}


export function createReactionStateApi(
  transport: typeof fetch = fetch
) {
  return createNetworkStateApi('hypersnap', transport);
}

export function createFarcasterStateApi(
  transport: typeof fetch = fetch
) {
  return createNetworkStateApi('farcaster', transport);
}
