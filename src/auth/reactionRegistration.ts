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
import { signMessageEnvelope } from '../protocol/signedEnvelope';
import { farcasterTimestamp } from '../protocol/reactionMessage';
import type { HypersnapSession } from './hypersnap';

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
  readonly reconciliation:
    ReturnType<typeof createReactionReconciliation>;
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
    reconciliation: createReactionReconciliation(),
    ...overrides
  };

  let state = initialReactionLifecycle();
  let key: PostingKey | null = null;
  let boundSession: HypersnapSession | undefined;
  let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
  let expirationTimer: ReturnType<typeof setTimeout> | undefined;
  let recoveryDeadline = 0;
  let lastClock = 0;
  let registeredFid: string | null = null;
  let registrationNonce: number | null = null;
  let registrationConfirmed = false;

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
    expected: HypersnapSession,
    signal: AbortSignal
  ): number {
    signal.throwIfAborted();

    const current = clock();

    if (
      currentSession() !== expected ||
      expected.identity.network !== 'hypersnap' ||
      expected.proof.network !== 'hypersnap' ||
      expected.identity.fid !== expected.proof.fid ||
      !Number.isSafeInteger(expected.expiresAt) ||
      !Number.isSafeInteger(expected.proof.expiresAt) ||
      expected.expiresAt <= current ||
      expected.proof.expiresAt <= current
    ) {
      throw new Error('Hypersnap identity changed or expired');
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
      throw new Error('Hypersnap identity required');
    }

    const session: HypersnapSession = candidate;

    const startedAt = checkSession(session, signal);
    const fid = session.identity.fid;
    const custody = session.proof.address.toLowerCase();

    const absoluteDeadline = Math.min(
      startedAt + LOCAL_LIFETIME,
      session.expiresAt,
      session.proof.expiresAt
    );

    advance({ type: 'begin' });

    const generation = state.generation;
    boundSession = session;
    registeredFid = fid;
    registrationNonce = null;
    registrationConfirmed = false;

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
        session.proof.address.toLowerCase() !== custody ||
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

      guard();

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

  function canPublish(): boolean {
    const current = getState();

    return key !== null &&
      !key.disposed &&
      canPublishReaction(current, deps.now());
  }

  return Object.freeze({
    register,
    revoke,
    getState,
    canPublish
  });
}
