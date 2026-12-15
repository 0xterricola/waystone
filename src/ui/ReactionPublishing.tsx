import { invalidateHypersnapProfileCards } from '../protocol/api';
import {
  invalidateHypersnapReplies
} from '../reader/replies';
import {
  invalidateCastEngagement
} from '../protocol/castEngagement';
import {
  recordConfirmedCastRemoval
} from '../protocol/firehose';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react';

import type { HypersnapSession } from '../auth/hypersnap';

import {
  publishingBindingChanged,
  isAuthorizationContextCurrent,
  isCurrentPublishingOperation,
  type AuthorizationContext
} from './publishingTransition';
import type { ReactionTarget } from '../protocol/reactionStateApi';
import type {
  createReactionRegistration
} from '../auth/reactionRegistration';

type Registration =
  ReturnType<typeof createReactionRegistration>;

type Operation =
  'authorize' | 'reaction' | 'reply' | 'original' |
  'remove' | 'revoke' | 'follow';

export function useReactionPublishing(
  session: HypersnapSession | undefined,
  profileVisible: boolean,
  selection: object | null
) {
  const currentSession = useRef(session);

  const renderedContext: AuthorizationContext = {
    session,
    selection,
    profileVisible
  };

  const committedContext = useRef(renderedContext);

  const registration = useRef<Registration | null>(null);

  const pending = useRef<{
    controller: AbortController;
    operation: Operation;
  } | null>(null);

  const [phase, setPhase] = useState('disabled');
  const [busy, setBusy] = useState<Operation | null>(null);
  const [message, setMessage] = useState('');
  const [qr, setQr] = useState('');
  const [actor, setActor] = useState<string | null>(null);
  const [followRevision, setFollowRevision] = useState(0);

  const authorizationRef = useRef<object | null>(null);
  const [authorization, setAuthorization] =
    useState<object | null>(null);

  function invalidateAuthorization(): void {
    authorizationRef.current = null;
    setAuthorization(null);
  }

  function refresh(): void {
    const state = registration.current?.getState();

    if (state?.phase !== 'active') {
      invalidateAuthorization();
    }
    setPhase(state?.phase ?? 'disabled');
  }

  useLayoutEffect(() => {
    const previous = committedContext.current;
    committedContext.current = renderedContext;

    if (
      publishingBindingChanged(previous, renderedContext)
    ) {
      invalidateAuthorization();

      if (pending.current?.operation !== 'revoke') {
        pending.current?.controller.abort();
      }

      // Force the engine to observe invalidation even
      // if a new selection contains the same session.
      currentSession.current = undefined;
      refresh();

      currentSession.current = session;
      refresh();
    }

    if (!profileVisible &&
        pending.current?.operation === 'authorize') {
      pending.current.controller.abort();
    }
  }, [session, selection, profileVisible]);

  useEffect(() => {
    if (phase === 'disabled' || phase === 'closed') return;

    const timer = setInterval(refresh, 1000);

    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);

    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      document.removeEventListener(
        'visibilitychange', refresh
      );
    };
  }, [phase]);

  useEffect(() => {
    return () => {
      pending.current?.controller.abort();
      registration.current?.cancelReaction();
    };
  }, []);

  async function run(
    operation: Operation,
    action: (signal: AbortSignal) => Promise<void>
  ): Promise<void> {
    if (pending.current) return;

    const controller = new AbortController();

    pending.current = { controller, operation };

    setBusy(operation);
    setMessage('');
    setQr('');

    try {
      await action(controller.signal);
    } catch (error) {
      setMessage(
        controller.signal.aborted
          ? 'Cancelled. Remote outcome may require verification.'
          : error instanceof Error
            ? error.message
            : 'Publishing operation failed'
      );
    } finally {
      if (pending.current?.controller === controller) {
        pending.current = null;
        setBusy(null);
        setQr('');
        refresh();
      }
    }
  }

  function cancel(): void {
    pending.current?.controller.abort();
  }

  function authorize(): Promise<void> {
    // Capture the originating render, never substitute
    // a newer session for an old event callback.
    const expected = session;
    const expectedContext = renderedContext;

    function requireCurrentContext(): void {
      if (!isAuthorizationContextCurrent(
        expectedContext,
        committedContext.current
      )) {
        throw new Error(
          'Publishing selection or profile changed'
        );
      }
    }

    if (!expected || !isAuthorizationContextCurrent(
      expectedContext,
      committedContext.current
    )) {
      return Promise.resolve();
    }

    return run('authorize', async signal => {
      const [module, qrCode] = await Promise.all([
        import('../auth/reactionRegistration'),
        import('qrcode')
      ]);

      signal.throwIfAborted();

      requireCurrentContext();

      if (currentSession.current !== expected) {
        throw new Error('Publishing identity changed');
      }

      const existingPhase =
        registration.current?.getState().phase;

      if (
        existingPhase &&
        existingPhase !== 'disabled' &&
        existingPhase !== 'closed'
      ) {
        throw new Error(
          'Existing signer requires recovery or revocation'
        );
      }

      if (!registration.current) {
        registration.current =
          module.createReactionRegistration(
            () => currentSession.current
          );
      }

      setActor(expected.identity.fid);

      await registration.current.register(
        signal,
        uri => {
          void qrCode.default.toDataURL(uri, {
            width: 240,
            margin: 2,
            errorCorrectionLevel: 'M'
          }).then(image => {
            if (isCurrentPublishingOperation(
              pending.current, signal
            )) {
              setQr(image);
            }
          }).catch(() => {
            if (isCurrentPublishingOperation(
              pending.current, signal
            )) {
              pending.current?.controller.abort();
            }
          });
        }
      );

      signal.throwIfAborted();
      requireCurrentContext();

      if (!registration.current.canPublish()) {
        throw new Error('Publishing authorization inactive');
      }

      const token = Object.freeze({});
      authorizationRef.current = token;
      setAuthorization(token);

      setMessage('Hypersnap publishing authorized.');
    });
  }

  function setReaction(
    target: ReactionTarget & { readonly network: string },
    kind: 'like' | 'recast',
    liked: boolean,
    expectedActor: string,
    expectedAuthorization: object
  ): Promise<void> {
    const network = target.network;

    const snapshot = Object.freeze({
      fid: target.fid,
      hash: target.hash.toLowerCase()
    });

    return run('reaction', async signal => {
      const active = registration.current;

      if (
        !active?.canPublish() ||
        network !== 'hypersnap' ||
        currentSession.current?.identity.network !== network ||
        currentSession.current?.identity.fid !== expectedActor ||
        authorizationRef.current !== expectedAuthorization
      ) {
        throw new Error(
          'Reaction authorization or target network changed'
        );
      }

      const result = await (
        kind === 'like'
          ? active.setLike(snapshot, liked, signal)
          : active.setRecast(snapshot, liked, signal)
      );

      if (result.status !== 'unchanged') {
        invalidateCastEngagement(snapshot);
      }

      const label = kind === 'like' ? 'Like' : 'Recast';

      setMessage(
        result.status === 'unchanged'
          ? liked
            ? `${label} already present.`
            : `${label} already absent.`
          : liked
            ? `${label} confirmed on both nodes.`
            : `${label} absence confirmed on both nodes.`
      );
    });
  }

  function setLike(
    target: ReactionTarget & { readonly network: string },
    liked: boolean,
    expectedActor: string,
    expectedAuthorization: object
  ): Promise<void> {
    return setReaction(
      target, 'like', liked,
      expectedActor, expectedAuthorization
    );
  }

  function setRecast(
    target: ReactionTarget & { readonly network: string },
    recast: boolean,
    expectedActor: string,
    expectedAuthorization: object
  ): Promise<void> {
    return setReaction(
      target, 'recast', recast,
      expectedActor, expectedAuthorization
    );
  }

  async function setFollow(
    targetFid: string,
    following: boolean,
    expectedActor: string,
    expectedAuthorization: object
  ): Promise<void> {
    try {
      await run('follow', async signal => {
        const active = registration.current;

        if (!active?.canPublish() ||
            authorizationRef.current !== expectedAuthorization ||
            currentSession.current?.identity.fid !== expectedActor ||
            currentSession.current?.identity.network !== 'hypersnap' ||
            targetFid === expectedActor) {
          throw new Error('Follow authorization or target changed');
        }

        const result = await active.setFollow(
          targetFid, following, signal
        );

        if (result.status === 'confirmed') {
          invalidateHypersnapProfileCards(
            expectedActor,
            result.targetFid
          );
        }

        setMessage(
          result.status === 'unchanged'
            ? following
              ? 'Already following this character.'
              : 'Already not following this character.'
            : following
              ? 'Follow confirmed on both nodes.'
              : 'Relationship absence confirmed on both nodes.'
        );
      });
    } finally {
      // Never infer the relationship from the requested action.
      // Every attempted operation requires fresh discovery.
      setFollowRevision(value => value + 1);
    }
  }

  async function publishReply(
    parent: ReactionTarget,
    text: string,
    expectedActor: string,
    expectedAuthorization: object
  ): Promise<boolean> {
    const snapshot = { ...parent };
    let confirmed = false;

    await run('reply', async signal => {
      const active = registration.current;

      if (!active?.canPublish() ||
          authorizationRef.current !== expectedAuthorization ||
          currentSession.current?.identity.fid !== expectedActor) {
        throw new Error('Reply publishing identity changed');
      }

      await active.publishReply(snapshot, text, signal);

      confirmed = true;
      invalidateCastEngagement(snapshot);
      invalidateHypersnapReplies(snapshot);

      setMessage('Reply confirmed on both nodes.');
    });

    return confirmed;
  }

  async function publishOriginalCast(
    text: string,
    expectedActor: string,
    expectedAuthorization: object
  ): Promise<boolean> {
    let confirmed = false;

    await run('original', async signal => {
      const active = registration.current;

      if (!active?.canPublish() ||
          authorizationRef.current !== expectedAuthorization ||
          currentSession.current?.identity.fid !== expectedActor) {
        throw new Error('Cast publishing authorization changed');
      }

      await active.publishOriginalCast(text, signal);

      confirmed = true;
      setMessage('Cast confirmed on both nodes.');
    });

    return confirmed;
  }

  async function removeCast(
    target: ReactionTarget,
    expectedActor: string,
    expectedAuthorization: object
  ): Promise<boolean> {
    const snapshot = Object.freeze({ ...target });
    let confirmed = false;

    await run('remove', async signal => {
      const active = registration.current;

      if (!active?.canPublish() ||
          authorizationRef.current !== expectedAuthorization ||
          currentSession.current?.identity.fid !== expectedActor ||
          snapshot.fid !== expectedActor) {
        throw new Error('Deletion authorization changed');
      }

      const result = await active.removeCast(snapshot, signal);

      recordConfirmedCastRemoval(
        result.target.fid,
        result.target.hash
      );

      confirmed = true;
      invalidateCastEngagement(result.target);
      setMessage('Cast deletion confirmed on both nodes.');
    });

    return confirmed;
  }

  function revoke(): Promise<void> {
    return run('revoke', async signal => {
      if (!registration.current) {
        throw new Error('No publishing authorization');
      }

      invalidateAuthorization();
      await registration.current.revoke(signal);

      setMessage('Signer absence confirmed on both nodes.');
      setActor(null);
    });
  }

  return {
    network: 'hypersnap' as const,
    phase,
    busy,
    message,
    qr,
    actor,
    connected: session !== undefined,
    authorize,
    setLike,
    setRecast,
    setFollow,
    followRevision,
    publishReply,
    publishOriginalCast,
    removeCast,
    authorization,
    revoke,
    cancel
  };
}

export type ReactionPublishing =
  ReturnType<typeof useReactionPublishing>;

export function ReactionPublishingPanel({
  publishing
}: {
  publishing: ReactionPublishing;
}) {
  const {
    phase, busy, message, actor, connected, qr,
    authorize, revoke, cancel
  } = publishing;

  const available = phase === 'disabled' ||
    phase === 'closed';

  const recoverable = phase === 'active' ||
    phase === 'uncertain';

  return (
    <section className="player-identity reaction-publishing">
      <h3>Hypersnap Publishing</h3>

      <p role="status">
        {busy
          ? `${busy.toUpperCase()} · PENDING`
          : phase.toUpperCase()}
        {actor && ` · FID ${actor}`}
      </p>

      {available && !busy && (
        <small>
          Authorize casts, cast deletion, reactions and links
          for your Hypersnap account. Waystone uses link
          permissions for following and unfollowing.
          Local authorization expires after one hour.
        </small>
      )}

      {available && !busy && (
        <button
          className="pause-item"
          disabled={!connected}
          onClick={() => void authorize()}
        >
          Enable publishing
        </button>
      )}

      {qr && busy === 'authorize' && (
        <img
          className="player-signin-qr"
          src={qr}
          alt="Publishing authorization wallet QR code"
        />
      )}

      {busy === 'authorize' && (
        <small>
          Connect your wallet and approve the two
          publishing authorization signatures.
        </small>
      )}

      {busy && (
        <button
          className="pause-item"
          onClick={cancel}
        >
          Cancel pending operation
        </button>
      )}

      {recoverable && !busy && (
        <button
          className="pause-item"
          onClick={() => void revoke()}
        >
          {phase === 'uncertain'
            ? 'Reconcile / revoke signer'
            : 'Revoke publishing signer'}
        </button>
      )}

      {phase === 'uncertain' && (
        <small role="alert">
          Publishing disabled. Remote signer state
          remains unresolved.
        </small>
      )}

      {message && <small role="status">{message}</small>}

      <small>
        Separate wallet approval. One-hour local limit.
        Restricted publishing key, held in memory.
        Authorization permits original casts, replies, deletion
        of your own casts, likes, unlikes, recasts and undo recast.
        Deletion authority applies to existing and newly published
        casts owned by this account.
        Following and unfollowing are permitted.
        Profile changes are not permitted.
        Closing this page can prevent remote revocation.
      </small>
    </section>
  );
}
