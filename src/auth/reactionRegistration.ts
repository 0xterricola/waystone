import {
  createReactionAuthorization,
  type AuthorizationInput
} from './reactionAuthorization';

import {
  initialReactionLifecycle,
  advanceReactionLifecycle,
  canPublishReaction,
  type LifecycleEvent
} from './reactionLifecycle';

import {
  createPostingKey,
  type PostingKey
} from './postingKey';

import { createReactionCustodyVerifier } from './reactionCustody';
import { createReactionSignerApi } from './reactionSignerApi';
import {
  createReactionReconciliation
} from './reactionReconciliation';
import { createReactionSubmission } from '../protocol/reactionSubmission';
import { approveReactionKeyWithWalletConnect } from './walletConnect';
import {
  encodeReactionKeyAdd,
  encodeReactionKeySelfRemove
} from '../protocol/keyMessage';

import { nextSignerNonce } from './reactionSignerState';
import {
  encodeFollowMessageData
} from '../protocol/linkMessage';
import { signMessageEnvelope } from '../protocol/signedEnvelope';
import {
  farcasterTimestamp,
  encodeReactionMessageData,
  requireReactionKind,
  type ReactionKind
} from '../protocol/reactionMessage';

import {
  createReactionStateApi,
  type ReactionTarget
} from '../protocol/reactionStateApi';
import type { HypersnapSession } from './hypersnap';
import {
  encodeReplyMessageData,
  encodeOriginalCastMessageData,
  encodeCastRemoveMessageData,
  validateReplyText
} from '../protocol/replyMessage';

const LOCAL_LIFETIME = 3600_000;
const RECOVERY_GRACE = 600_000;

type Approval = typeof approveReactionKeyWithWalletConnect;

export interface RegistrationDependencies {
  readonly createKey: typeof createPostingKey;
  readonly custody: ReturnType<typeof createReactionCustodyVerifier>;
  readonly signers: ReturnType<typeof createReactionSignerApi>;
  readonly submission: ReturnType<typeof createReactionSubmission>;
  readonly approve: Approval;
  readonly now: () => number;
  readonly reactions:
    ReturnType<typeof createReactionStateApi>;
  readonly reconciliation:
    ReturnType<typeof createReactionReconciliation>;
}

interface RegistrationSession {
  readonly identity: {
    readonly fid: string;
    readonly network: 'hypersnap' | 'farcaster';
  };
}

export interface RegistrationSessionPolicy<
  Session extends RegistrationSession
> {
  readonly network: 'hypersnap' | 'farcaster';
  readonly validate: (session: Session, now: number) => void;
  readonly custody: (session: Session) => string;
  readonly expiresAt: (session: Session) => number;
}

export function createReactionRegistration(
  currentSession: () => HypersnapSession | undefined,
  overrides: Partial<RegistrationDependencies> = {}
) {
  const deps: RegistrationDependencies = {
    createKey: createPostingKey,
    custody: createReactionCustodyVerifier(),
    signers: createReactionSignerApi(),
    submission: createReactionSubmission(),
    approve: approveReactionKeyWithWalletConnect,
    now: Date.now,
    reactions: createReactionStateApi(),
    reconciliation: createReactionReconciliation(),
    ...overrides
  };

  return createBoundReactionRegistration(
    currentSession,
    {
      network: 'hypersnap',
      validate(session, now) {
        if (
          session.identity.network !== 'hypersnap' ||
          session.proof.network !== 'hypersnap' ||
          session.identity.fid !== session.proof.fid ||
          !Number.isSafeInteger(session.expiresAt) ||
          !Number.isSafeInteger(session.proof.expiresAt) ||
          session.expiresAt <= now ||
          session.proof.expiresAt <= now
        ) {
          throw new Error('Hypersnap identity changed or expired');
        }
      },
      custody: session => session.proof.address.toLowerCase(),
      expiresAt: session => Math.min(
        session.expiresAt,
        session.proof.expiresAt
      )
    },
    deps
  );
}

export function createBoundReactionRegistration<
  Session extends RegistrationSession
>(
  currentSession: () => Session | undefined,
  policy: RegistrationSessionPolicy<Session>,
  dependencies: RegistrationDependencies
) {
  const deps = Object.freeze({ ...dependencies });
  const sessionPolicy = Object.freeze({ ...policy });
  const network = sessionPolicy.network;

  if (network !== 'hypersnap' && network !== 'farcaster') {
    throw new Error('Unsupported publishing network');
  }

  const label = network === 'hypersnap'
    ? 'Hypersnap'
    : 'Farcaster';

  let state = initialReactionLifecycle();
  let key: PostingKey | null = null;
  let boundSession: Session | undefined;
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  let expirationTimer: ReturnType<typeof setTimeout> | undefined;
  let recoveryDeadline = 0;
  let lastClock = 0;
  let registeredFid: string | null = null;
  let registrationNonce: number | null = null;
  let registrationConfirmed = false;
  let reactionPending = false;
  let reactionController: AbortController | null = null;
  let lastReactionTimestamp = 0;

  function advance(event: LifecycleEvent): void {
    state = advanceReactionLifecycle(state, event);
  }

  function disposeKey(): void {
    clearTimeout(recoveryTimer);
    clearTimeout(expirationTimer);
    key?.dispose();
    key = null;
    boundSession = undefined;
  }

  function clock(): number {
    const current = deps.now();

    if (!Number.isSafeInteger(current) ||
        current <= 0 ||
        current < lastClock) {
      throw new Error('Invalid or regressed authorization clock');
    }

    lastClock = current;
    return current;
  }

  function checkSession(
    expected: Session,
    signal: AbortSignal
  ): number {
    signal.throwIfAborted();

    const current = clock();

    if (
      !expected ||
      currentSession() !== expected ||
      expected.identity.network !== network
    ) {
      throw new Error(`${label} identity changed or expired`);
    }

    sessionPolicy.validate(expected, current);

    const expiresAt = sessionPolicy.expiresAt(expected);

    if (!Number.isSafeInteger(expiresAt) ||
        expiresAt <= current) {
      throw new Error(`${label} identity changed or expired`);
    }

    return current;
  }

  function retainForRecovery(): void {
    clearTimeout(recoveryTimer);

    const remaining = Math.max(
      0, recoveryDeadline - deps.now()
    );

    recoveryTimer = setTimeout(() => {
      if (state.phase === 'uncertain') {
        disposeKey();
      }
    }, remaining);
  }

  function getState() {
    if (state.phase === 'active') {
      try {
        const current = checkSession(
          boundSession!,
          new AbortController().signal
        );

        advance({ type: 'expire', now: current });
      } catch {
        advance({
          type: 'fail',
          generation: state.generation
        });
      }

      if (state.phase !== 'active') {
        retainForRecovery();
      }
    }

    return state;
  }

  async function register(
    signal: AbortSignal,
    onUri: (uri: string) => void
  ) {
    signal.throwIfAborted();

    const candidate = currentSession();

    if (!candidate) {
      throw new Error(`${label} identity required`);
    }

    const session: Session = candidate;

    const startedAt = checkSession(session, signal);
    const fid = session.identity.fid;
    const custody = sessionPolicy.custody(session).toLowerCase();

    const absoluteDeadline = Math.min(
      startedAt + LOCAL_LIFETIME,
      sessionPolicy.expiresAt(session)
    );

    if (
      !Number.isSafeInteger(absoluteDeadline) ||
      absoluteDeadline <= startedAt
    ) {
      throw new Error('Invalid authorization lifetime');
    }

    advance({ type: 'begin' });

    const generation = state.generation;
    boundSession = session;
    registeredFid = fid;
    registrationNonce = null;
    registrationConfirmed = false;
    lastReactionTimestamp = 0;

    recoveryDeadline =
      startedAt + LOCAL_LIFETIME + RECOVERY_GRACE;

    const operationSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(480_000)
    ]);

    let dispatched = false;

    function guard(): number {
      const current = checkSession(
        session, operationSignal
      );

      if (
        session.identity.fid !== fid ||
        sessionPolicy.custody(session).toLowerCase() !== custody ||
        current >= absoluteDeadline
      ) {
        throw new Error('Authorization identity or lifetime changed');
      }

      return current;
    }

    try {
      await deps.custody.verify(
        fid, custody, operationSignal
      );

      guard();

      key = await deps.createKey();

      guard();

      const nonces = await deps.signers.getNonces(
        fid, operationSignal
      );

      const timestamp = farcasterTimestamp(guard());

      const input: AuthorizationInput = {
        fid,
        custody,
        publicKey: key.publicKey,
        currentUserNonce: nonces.user,
        timestamp
      };

      const expected = createReactionAuthorization(input);

      const approval = await deps.approve(
        input, operationSignal, onUri
      );

      function checkApproval(): void {
        const current = farcasterTimestamp(guard());

        if (
          approval.nonce !== expected.nonce ||
          approval.deadline !== expected.deadline ||
          current < timestamp ||
          current >= expected.deadline
        ) {
          throw new Error('Registration approval expired or mismatched');
        }
      }

      checkApproval();

      await deps.custody.verify(
        fid, custody, operationSignal
      );

      const latest = await deps.signers.getNonces(
        fid, operationSignal
      );

      if (latest.user !== nonces.user) {
        throw new Error('Registration nonce changed');
      }

      checkApproval();

      const envelope = await signMessageEnvelope(
        encodeReactionKeyAdd({
          fid,
          publicKey: key.publicKey,
          timestamp,
          nonce: approval.nonce,
          deadline: approval.deadline,
          metadata: approval.metadata,
          custodySignature: approval.custodySignature
        }),
        key
      );

      checkApproval();

      registrationNonce = approval.nonce;

      advance({ type: 'dispatch', generation });
      dispatched = true;

      const result = await deps.submission.submit(
        envelope.bytes, operationSignal
      );

      if (result.status === 'rejected') {
        throw new Error('Registration submission rejected');
      }

      // An unknown submission may still have registered the key.
      // Inspect remote state without repeating the submission.
      const expectedSigner = {
        fid,
        publicKey: key.publicKey,
        nonce: approval.nonce
      };

      const confirmation = await deps.reconciliation.confirm(
        readSignal => {
          guard();
          return deps.signers.confirmSigner(
            expectedSigner, readSignal
          );
        },
        () => {
          guard();
          return true;
        },
        operationSignal
      );

      registrationConfirmed = true;

      const confirmedAt = guard();

      const expiresAt = Math.min(
        absoluteDeadline,
        confirmation.expiresAt * 1000
      );

      advance({
        type: 'confirm',
        generation,
        now: confirmedAt,
        expiresAt
      });

      expirationTimer = setTimeout(
        getState,
        Math.max(0, expiresAt - confirmedAt)
      );

      return state;
    } catch (error) {
      advance({ type: 'fail', generation });

      if (dispatched) {
        retainForRecovery();
      } else {
        disposeKey();
      }

      throw error;
    }
  }

  async function revoke(signal: AbortSignal) {
    signal.throwIfAborted();

    if (reactionPending) {
      throw new Error('Reaction operation still pending');
    }

    getState();

    if (
      state.phase !== 'active' &&
      state.phase !== 'uncertain'
    ) {
      throw new Error('No revocable authorization');
    }

    const postingKey = key;
    const fid = registeredFid;
    const nonce = registrationNonce;

    if (!postingKey || postingKey.disposed ||
        !fid || nonce === null) {
      throw new Error('Local revocation key unavailable');
    }

    const generation = state.generation;

    advance({ type: 'revoke', generation });

    clearTimeout(expirationTimer);
    clearTimeout(recoveryTimer);

    const operationSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(120_000)
    ]);

    function guard(): number {
      operationSignal.throwIfAborted();

      const current = clock();

      if (
        state.phase !== 'revoking' ||
        state.generation !== generation ||
        key !== postingKey ||
        postingKey!.disposed ||
        current >= recoveryDeadline
      ) {
        throw new Error('Revocation recovery window expired');
      }

      return current;
    }

    try {
      guard();

      // An uncertain KEY_ADD may still be pending.
      // Absence alone cannot establish its removal.
      if (!registrationConfirmed) {
        await deps.reconciliation.confirm(
          readSignal => {
            guard();
            return deps.signers.confirmSigner({
              fid,
              publicKey: postingKey.publicKey,
              nonce
            }, readSignal);
          },
          () => {
            guard();
            return true;
          },
          operationSignal
        );

        guard();
        registrationConfirmed = true;
      }

      const absent = await deps.signers.confirmSignerAbsent(
        fid, postingKey.publicKey, operationSignal
      );

      guard();

      if (absent) {
        advance({ type: 'removed', generation });
        disposeKey();

        return {
          status: 'absent' as const,
          state
        };
      }

      const nonces = await deps.signers.getNonces(
        fid, operationSignal
      );

      const timestamp = farcasterTimestamp(guard());

      const envelope = await signMessageEnvelope(
        encodeReactionKeySelfRemove({
          fid,
          publicKey: postingKey.publicKey,
          timestamp,
          deadline: timestamp + 300,
          nonce: nextSignerNonce(nonces.requester)
        }),
        postingKey
      );

      if (farcasterTimestamp(guard()) >= timestamp + 300) {
        throw new Error('Revocation envelope expired');
      }

      // Submit once. Even an ambiguous transport result
      // can be reconciled through subsequent reads.
      await deps.submission.submit(
        envelope.bytes, operationSignal
      );

      guard();

      await deps.reconciliation.confirm(
        readSignal => {
          guard();
          return deps.signers.confirmSignerAbsent(
            fid, postingKey.publicKey, readSignal
          );
        },
        absent => {
          guard();
          return absent === true;
        },
        operationSignal
      );

      guard();

      advance({ type: 'removed', generation });
      disposeKey();

      return {
        status: 'absent' as const,
        state
      };
    } catch (error) {
      advance({ type: 'fail', generation });
      retainForRecovery();

      throw error;
    }
  }

  function cancelReaction(): boolean {
    if (!reactionController) return false;

    reactionController.abort();
    return true;
  }

  async function setReaction(
    target: ReactionTarget,
    kind: ReactionKind,
    liked: boolean,
    signal: AbortSignal
  ) {
    signal.throwIfAborted();
    requireReactionKind(kind);

    if (typeof liked !== 'boolean') {
      throw new Error('Invalid desired reaction state');
    }

    if (reactionPending) {
      throw new Error('Reaction operation already pending');
    }

    if (!canPublish()) {
      throw new Error('Reaction authorization inactive');
    }

    const postingKey = key;
    const session = boundSession;
    const fid = registeredFid;
    const nonce = registrationNonce;

    if (!postingKey || !session ||
        !fid || nonce === null) {
      throw new Error('Missing active reaction credentials');
    }

    const generation = state.generation;
    const snapshot = Object.freeze({
      fid: target.fid,
      hash: target.hash.toLowerCase()
    });

    const cancellation = new AbortController();

    const operationSignal = AbortSignal.any([
      signal,
      cancellation.signal,
      AbortSignal.timeout(120_000)
    ]);

    function guard(): number {
      operationSignal.throwIfAborted();

      if (
        state.generation !== generation ||
        key !== postingKey ||
        !canPublish() ||
        currentSession() !== session ||
        session!.identity.fid !== fid
      ) {
        throw new Error('Reaction authorization changed or expired');
      }

      return clock();
    }

    reactionPending = true;
    reactionController = cancellation;

    let dispatched = false;

    try {
      guard();

      const previous = await (
        kind === 'like'
          ? deps.reactions.getLike(
              fid, snapshot, operationSignal
            )
          : deps.reactions.getReaction(
              fid, snapshot, kind, operationSignal
            )
      );

      guard();

      if (previous.liked === liked) {
        return {
          status: 'unchanged' as const,
          liked,
          target: snapshot
        };
      }

      await deps.signers.confirmSigner({
        fid,
        publicKey: postingKey.publicKey,
        nonce
      }, operationSignal);

      const timestamp = farcasterTimestamp(guard());

      if (
        timestamp <= lastReactionTimestamp ||
        (previous.liked &&
          timestamp <= previous.timestamp)
      ) {
        throw new Error('Reaction timestamp conflict');
      }

      const envelope = await signMessageEnvelope(
        encodeReactionMessageData({
          fid,
          targetFid: snapshot.fid,
          targetHash: snapshot.hash,
          operation: liked ? 'add' : 'remove',
          timestamp
        }, kind),
        postingKey
      );

      guard();

      lastReactionTimestamp = timestamp;
      dispatched = true;

      const submission = await deps.submission.submit(
        envelope.bytes, operationSignal
      );

      guard();

      if (submission.status === 'rejected') {
        throw new Error('Reaction submission rejected');
      }

      await deps.reconciliation.confirm(
        readSignal => {
          guard();

          return kind === 'like'
            ? deps.reactions.getLike(
                fid, snapshot, readSignal
              )
            : deps.reactions.getReaction(
                fid, snapshot, kind, readSignal
              );
        },
        result => {
          guard();

          if (!liked) {
            return result.liked === false;
          }

          return result.liked &&
            result.hash === envelope.hash &&
            result.signer === postingKey!.publicKey &&
            result.timestamp === timestamp;
        },
        operationSignal
      );

      guard();

      return {
        status: 'confirmed' as const,
        liked,
        target: snapshot,
        messageHash: envelope.hash,
        evidence: kind === 'like'
          ? liked
            ? 'matching-active-like' as const
            : 'observed-like-absence' as const
          : liked
            ? 'matching-active-recast' as const
            : 'observed-recast-absence' as const
      };
    } catch (error) {
      if (dispatched) {
        advance({ type: 'fail', generation });
        retainForRecovery();
      }

      throw error;
    } finally {
      reactionController = null;
      reactionPending = false;
    }
  }

  async function setFollow(
    targetFid: string,
    following: boolean,
    signal: AbortSignal
  ) {
    signal.throwIfAborted();

    if (typeof following !== 'boolean') {
      throw new Error('Invalid desired relationship state');
    }

    if (typeof targetFid !== 'string' ||
        !/^[1-9][0-9]{0,19}$/.test(targetFid) ||
        BigInt(targetFid) > 18446744073709551615n) {
      throw new Error('Invalid relationship target FID');
    }

    if (reactionPending) {
      throw new Error('Publishing operation already pending');
    }

    if (!canPublish()) {
      throw new Error('Publishing authorization inactive');
    }

    const postingKey = key;
    const session = boundSession;
    const fid = registeredFid;
    const nonce = registrationNonce;

    if (!postingKey || !session ||
        !fid || nonce === null) {
      throw new Error('Missing active publishing credentials');
    }

    const generation = state.generation;
    const target = targetFid;

    const cancellation = new AbortController();

    const operationSignal = AbortSignal.any([
      signal,
      cancellation.signal,
      AbortSignal.timeout(120_000)
    ]);

    function guard(): number {
      operationSignal.throwIfAborted();

      if (
        state.generation !== generation ||
        key !== postingKey ||
        !canPublish() ||
        currentSession() !== session ||
        session!.identity.fid !== fid
      ) {
        throw new Error(
          'Publishing authorization changed or expired'
        );
      }

      return clock();
    }

    reactionPending = true;
    reactionController = cancellation;

    let dispatched = false;

    try {
      guard();

      const previous = await deps.reactions.getFollow(
        fid, target, operationSignal
      );

      guard();

      if (previous.following === following) {
        return {
          status: 'unchanged' as const,
          following,
          targetFid: target
        };
      }

      await deps.signers.confirmSigner({
        fid,
        publicKey: postingKey.publicKey,
        nonce
      }, operationSignal);

      const timestamp = farcasterTimestamp(guard());

      if (
        timestamp <= lastReactionTimestamp ||
        (previous.following &&
          timestamp <= previous.timestamp)
      ) {
        throw new Error('Follow timestamp conflict');
      }

      const envelope = await signMessageEnvelope(
        encodeFollowMessageData({
          fid,
          targetFid: target,
          operation: following ? 'add' : 'remove',
          timestamp
        }),
        postingKey
      );

      guard();

      lastReactionTimestamp = timestamp;
      dispatched = true;

      const submission = await deps.submission.submit(
        envelope.bytes, operationSignal
      );

      guard();

      if (submission.status === 'rejected') {
        throw new Error('Follow submission rejected');
      }

      await deps.reconciliation.confirm(
        readSignal => {
          guard();

          return deps.reactions.getFollow(
            fid, target, readSignal
          );
        },
        result => {
          guard();

          if (!following) {
            return result.following === false;
          }

          return result.following &&
            result.hash === envelope.hash &&
            result.signer === postingKey.publicKey &&
            result.timestamp === timestamp &&
            result.displayTimestamp === null;
        },
        operationSignal
      );

      guard();

      return {
        status: 'confirmed' as const,
        following,
        targetFid: target,
        messageHash: envelope.hash,
        evidence: following
          ? 'matching-active-follow' as const
          : 'observed-follow-absence' as const
      };
    } catch (error) {
      if (dispatched) {
        advance({ type: 'fail', generation });
        retainForRecovery();
      }

      throw error;
    } finally {
      reactionController = null;
      reactionPending = false;
    }
  }

  function setLike(
    target: ReactionTarget,
    liked: boolean,
    signal: AbortSignal
  ) {
    return setReaction(target, 'like', liked, signal);
  }

  function setRecast(
    target: ReactionTarget,
    recast: boolean,
    signal: AbortSignal
  ) {
    return setReaction(target, 'recast', recast, signal);
  }

  type CastOperation =
    | { readonly kind: 'original'; readonly text: string }
    | {
        readonly kind: 'reply';
        readonly parent: ReactionTarget;
        readonly text: string;
      }
    | {
        readonly kind: 'remove';
        readonly target: ReactionTarget;
      };

  async function executeCast(
    operation: CastOperation,
    signal: AbortSignal
  ) {
    signal.throwIfAborted();

    if (reactionPending) {
      throw new Error('Reaction operation already pending');
    }

    if (!canPublish()) {
      throw new Error('Reaction authorization inactive');
    }

    const postingKey = key;
    const session = boundSession;
    const fid = registeredFid;
    const nonce = registrationNonce;

    if (!postingKey || !session ||
        !fid || nonce === null) {
      throw new Error('Missing active publishing credentials');
    }

    const generation = state.generation;
    const custody = sessionPolicy.custody(session).toLowerCase();

    const cancellation = new AbortController();

    const operationSignal = AbortSignal.any([
      signal,
      cancellation.signal,
      AbortSignal.timeout(120_000)
    ]);

    function guard(): number {
      operationSignal.throwIfAborted();

      if (
        state.generation !== generation ||
        key !== postingKey ||
        !canPublish() ||
        currentSession() !== session ||
        session!.identity.fid !== fid ||
        sessionPolicy.custody(session!).toLowerCase() !== custody
      ) {
        throw new Error(
          'Publishing authorization changed or expired'
        );
      }

      return clock();
    }

    function encode(timestamp: number): Uint8Array {
      if (operation.kind === 'original') {
        return encodeOriginalCastMessageData({
          fid: fid!,
          text: operation.text,
          timestamp
        });
      }

      if (operation.kind === 'reply') {
        return encodeReplyMessageData({
          fid: fid!,
          parentFid: operation.parent.fid,
          parentHash: operation.parent.hash,
          text: operation.text,
          timestamp
        });
      }

      return encodeCastRemoveMessageData({
        fid: fid!,
        targetFid: operation.target.fid,
        targetHash: operation.target.hash,
        timestamp
      });
    }

    // Validate ownership and wire intent before any network reads.
    encode(farcasterTimestamp(guard()));

    reactionPending = true;
    reactionController = cancellation;

    let dispatched = false;

    try {
      guard();

      if (operation.kind !== 'original') {
        const target = operation.kind === 'reply'
          ? operation.parent
          : operation.target;

        await deps.reactions.confirmTarget(
          target, operationSignal
        );

        guard();
      }

      await deps.signers.confirmSigner({
        fid,
        publicKey: postingKey.publicKey,
        nonce
      }, operationSignal);

      const timestamp = farcasterTimestamp(guard());

      if (timestamp <= lastReactionTimestamp) {
        throw new Error('Publishing timestamp conflict');
      }

      const envelope = await signMessageEnvelope(
        encode(timestamp),
        postingKey
      );

      guard();

      const expected = Object.freeze({
        fid,
        hash: envelope.hash,
        signer: postingKey.publicKey,
        timestamp
      });

      lastReactionTimestamp = timestamp;
      dispatched = true;

      const submission = await deps.submission.submit(
        envelope.bytes, operationSignal
      );

      guard();

      if (submission.status === 'rejected') {
        const label = operation.kind === 'reply'
          ? 'Reply'
          : operation.kind === 'remove'
            ? 'Cast removal'
            : 'Original cast';

        throw new Error(`${label} submission rejected`);
      }

      await deps.reconciliation.confirm(
        readSignal => {
          guard();

          if (operation.kind === 'original') {
            return deps.reactions.confirmOriginalCast(
              Object.freeze({
                ...expected,
                text: operation.text
              }),
              readSignal
            );
          }

          if (operation.kind === 'reply') {
            return deps.reactions.confirmReply(
              Object.freeze({
                ...expected,
                parent: operation.parent,
                text: operation.text
              }),
              readSignal
            );
          }

          return deps.reactions.confirmCastRemoval(
            Object.freeze({
              ...expected,
              target: operation.target
            }),
            readSignal
          );
        },
        confirmed => {
          guard();
          return confirmed === true;
        },
        operationSignal
      );

      guard();

      return envelope.hash;

    } catch (error) {
      if (dispatched) {
        advance({ type: 'fail', generation });
        retainForRecovery();
      }

      throw error;

    } finally {
      reactionController = null;
      reactionPending = false;
    }
  }

  async function publishReply(
    parent: ReactionTarget,
    text: string,
    signal: AbortSignal
  ) {
    signal.throwIfAborted();
    validateReplyText(text);

    const snapshot = Object.freeze({
      fid: parent.fid,
      hash: parent.hash.toLowerCase()
    });

    const messageHash = await executeCast(
      Object.freeze({
        kind: 'reply' as const,
        parent: snapshot,
        text
      }),
      signal
    );

    return {
      status: 'confirmed' as const,
      parent: snapshot,
      messageHash,
      evidence: 'matching-reply-on-both-nodes' as const
    };
  }

  async function publishOriginalCast(
    text: string,
    signal: AbortSignal
  ) {
    signal.throwIfAborted();
    validateReplyText(text);

    const messageHash = await executeCast(
      Object.freeze({
        kind: 'original' as const,
        text
      }),
      signal
    );

    return {
      status: 'confirmed' as const,
      messageHash,
      evidence: 'matching-original-cast-on-both-nodes' as const
    };
  }

  async function removeCast(
    target: ReactionTarget,
    signal: AbortSignal
  ) {
    signal.throwIfAborted();

    const snapshot = Object.freeze({
      fid: target.fid,
      hash: target.hash.toLowerCase()
    });

    const messageHash = await executeCast(
      Object.freeze({
        kind: 'remove' as const,
        target: snapshot
      }),
      signal
    );

    return {
      status: 'confirmed' as const,
      target: snapshot,
      messageHash,
      evidence: 'matching-removal-and-absence-on-both-nodes' as const
    };
  }

  function canPublish(): boolean {
    const current = getState();

    return key !== null &&
      !key.disposed &&
      canPublishReaction(current, deps.now());
  }

  return Object.freeze({
    register,
    revoke,
    setLike,
    setRecast,
    setFollow,
    publishReply,
    publishOriginalCast,
    removeCast,
    cancelReaction,
    getState,
    canPublish
  });
}
