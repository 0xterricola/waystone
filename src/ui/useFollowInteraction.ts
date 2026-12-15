import {
  useLayoutEffect,
  useState
} from 'react';

import type {
  FollowInteractionStatus
} from './followInteraction';

interface RelationshipSnapshot {
  readonly actor: string;
  readonly target: string;
  readonly authorization: object;
  readonly revision: number;
  readonly status: FollowInteractionStatus;
}

export function useFollowInteraction(
  actor: string | null,
  target: string | null,
  authorization: object | null,
  enabled: boolean,
  revision: number
): FollowInteractionStatus {
  const [snapshot, setSnapshot] =
    useState<RelationshipSnapshot | null>(null);

  useLayoutEffect(() => {
    setSnapshot(null);

    if (!enabled || !actor ||
        !target || !authorization) return;

    const controller = new AbortController();
    let active = true;

    function publish(status: FollowInteractionStatus) {
      if (!active || controller.signal.aborted) return;

      setSnapshot({
        actor: actor!,
        target: target!,
        authorization: authorization!,
        revision,
        status
      });
    }

    void (async () => {
      try {
        const { createReactionStateApi } =
          await import('../protocol/reactionStateApi');

        controller.signal.throwIfAborted();

        const state = await createReactionStateApi()
          .getFollow(actor, target, controller.signal);

        publish(
          state.following
            ? 'following'
            : 'not-following'
        );
      } catch {
        publish('unavailable');
      }
    })();

    return () => {
      active = false;
      controller.abort();
    };
  }, [actor, target, authorization, enabled, revision]);

  if (!enabled || !actor ||
      !target || !authorization) {
    return 'idle';
  }

  if (!snapshot ||
      snapshot.actor !== actor ||
      snapshot.target !== target ||
      snapshot.authorization !== authorization ||
      snapshot.revision !== revision) {
    return 'loading';
  }

  return snapshot.status;
}
