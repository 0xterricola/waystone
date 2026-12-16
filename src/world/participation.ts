import type {
  IdentitySession
} from '../auth/playerSessions';

import type {
  WorldAuthorization
} from './authorization';

import type {
  createWorldSyncEngine
} from './syncEngine';

import {
  createWorldNavigationResolver,
  type WorldNavigation
} from './navigation';

import {
  atlasDestination
} from './destination';

type Engine = ReturnType<typeof createWorldSyncEngine>;
type EngineSnapshot = ReturnType<Engine['getSnapshot']>;

export type ParticipationStage =
  | 'offline'
  | 'authorizing'
  | 'connecting'
  | 'active'
  | 'leaving'
  | 'failed';

export interface ParticipationRequest {
  readonly identity: IdentitySession['identity'];
  readonly sessionExpiresAt: number;
  readonly publicDisclosureAccepted: boolean;
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
}

interface ParticipationOptions {
  readonly isSessionCurrent:
    (session: IdentitySession) => boolean;

  readonly createEngine: (
    authorization: WorldAuthorization,
    request: ParticipationRequest,
    onChange: () => void
  ) => Promise<Engine>;

  readonly onChange?: () => void;
  readonly clock?: () => number;
}

interface Visit {
  readonly session: IdentitySession;
  readonly controller: AbortController;
  authorization?: WorldAuthorization;
  engine?: Engine;
}

export function createWorldParticipation(
  options: ParticipationOptions
) {
  const clock = options.clock ?? Date.now;

  const navigation =
    createWorldNavigationResolver();

  let stage: ParticipationStage = 'offline';
  let visit: Visit | null = null;
  let departing: Visit | null = null;
  let closing: Promise<void> | null = null;
  let disposed = false;

  function notify(): void {
    try {
      options.onChange?.();
    } catch {
      // Observers cannot interrupt session cleanup.
    }
  }

  function current(candidate: Visit): boolean {
    return (
      !disposed &&
      (visit === candidate || departing === candidate) &&
      !candidate.controller.signal.aborted &&
      candidate.session.expiresAt > clock() &&
      options.isSessionCurrent(
        candidate.session
      ) === true
    );
  }

  function requireCurrent(candidate: Visit): void {
    if (!current(candidate)) {
      throw new Error('World participation cancelled');
    }
  }

  function stop(
    graceful = false,
    terminal: 'offline' | 'failed' = 'offline'
  ): Promise<void> {
    if (closing) {
      if (!graceful) {
        departing?.controller.abort();
        departing?.authorization?.dispose();
      }

      return closing;
    }

    navigation.invalidate();

    const previous = visit;

    visit = null;

    if (!previous) {
      stage = terminal;
      notify();

      return Promise.resolve();
    }

    stage = 'leaving';

    if (graceful && previous.engine) {
      departing = previous;
    }

    if (!graceful || !previous.engine) {
      previous.controller.abort();
      previous.authorization?.dispose();
    }

    // Establish the cleanup promise before notifying UI.
    closing = Promise.resolve().then(async () => {
      try {
        if (graceful && previous.engine) {
          await previous.engine.leave();
        }
      } finally {
        previous.controller.abort();
        previous.authorization?.dispose();

        await previous.engine?.close();
      }
    }).then(() => {
      stage = terminal;
    }).catch(error => {
      stage = 'failed';
      throw error;
    }).finally(() => {
      departing = null;
      closing = null;
      notify();
    });

    notify();

    return closing;
  }

  async function begin(
    session: IdentitySession,
    consent: boolean,
    approve: (
      request: ParticipationRequest
    ) => Promise<WorldAuthorization>
  ): Promise<void> {
    if (
      disposed ||
      visit ||
      closing ||
      consent !== true ||
      session.expiresAt <= clock() ||
      options.isSessionCurrent(session) !== true
    ) {
      throw new Error('World participation unavailable');
    }

    const candidate: Visit = {
      session,
      controller: new AbortController()
    };

    visit = candidate;

    const request: ParticipationRequest =
      Object.freeze({
        identity: Object.freeze({
          ...session.identity
        }),
        sessionExpiresAt: session.expiresAt,
        publicDisclosureAccepted: true,
        signal: candidate.controller.signal,

        isCurrent: () =>
          current(candidate)
      });

    stage = 'authorizing';

    notify();

    try {
      requireCurrent(candidate);

      const authorization =
        await approve(request);

      candidate.authorization = authorization;

      requireCurrent(candidate);

      if (
        !authorization.isActive() ||
        authorization.credential.network !==
          request.identity.network ||
        authorization.credential.fid !==
          request.identity.fid ||
        authorization.credential.expiresAt >
          request.sessionExpiresAt
      ) {
        throw new Error(
          'World authorization identity mismatch'
        );
      }

      stage = 'connecting';

      notify();

      requireCurrent(candidate);

      const engine = await options.createEngine(
        authorization,
        request,
        () => {
          if (
            visit !== candidate ||
            !current(candidate)
          ) return;

          const next =
            candidate.engine?.getSnapshot();

          if (!next) return;

          if (
            next.phase === 'failed' ||
            next.phase === 'closed'
          ) {
            void stop(
              false,
              next.phase === 'failed'
                ? 'failed'
                : 'offline'
            ).catch(() => {});

            return;
          }

          notify();
        }
      );

      candidate.engine = engine;

      requireCurrent(candidate);

      await engine.start(atlasDestination());

      requireCurrent(candidate);

      if (engine.getSnapshot().phase !== 'active') {
        throw new Error('World connection unavailable');
      }

      stage = 'active';

      notify();
    } catch (error) {
      candidate.controller.abort();
      candidate.authorization?.dispose();

      if (visit === candidate) {
        await stop(false, 'failed');
      } else {
        // A cancelled approval or engine factory may
        // complete after the original visit was closed.
        await candidate.engine?.close();
      }

      throw error;
    }
  }

  async function navigate(
    destination: WorldNavigation
  ): Promise<void> {
    const candidate = visit;

    if (!candidate) return;

    if (!current(candidate)) {
      await stop(false);
      return;
    }

    if (stage !== 'active') {
      if (destination.kind !== 'atlas') {
        await stop(false);
      }

      return;
    }

    const result =
      await navigation.resolve(destination);

    if (
      !result ||
      visit !== candidate ||
      !current(candidate)
    ) return;

    if (result.kind === 'leave') {
      await stop(true);
      return;
    }

    if (result.kind === 'destination') {
      try {
        candidate.engine?.setDestination(
          result.destination
        );
      } catch {
        await stop(false, 'failed');
      }
    }
  }

  async function reconcile(): Promise<void> {
    if (
      (visit && !current(visit)) ||
      (departing && !current(departing))
    ) {
      await stop(false);
    }
  }

  function getSnapshot(): Readonly<{
    stage: ParticipationStage;
    world: EngineSnapshot | null;
  }> {
    return Object.freeze({
      stage,

      world:
        visit &&
        current(visit) &&
        stage === 'active'
          ? visit.engine?.getSnapshot() ?? null
          : null
    });
  }

  async function dispose(): Promise<void> {
    disposed = true;
    navigation.close();

    await stop(false);
  }

  return Object.freeze({
    begin,
    navigate,
    reconcile,
    getSnapshot,
    leave: () => stop(true),
    cancel: () => stop(false),
    dispose
  });
}
