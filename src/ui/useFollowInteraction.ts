import {
  useLayoutEffect,
  useState
} from 'react';

import type {
  FollowInteractionStatus
} from './followInteraction';
import {
  createFollowInteractionRefresh
} from './followInteractionRefresh';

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

    let active = true;

    function publish(status: FollowInteractionStatus) {
      if (!active) return;

      setSnapshot({
        actor: actor!,
        target: target!,
        authorization: authorization!,
        revision,
        status
      });
    }

    const refresh = createFollowInteractionRefresh(
      async signal => {
        const { createReactionStateApi } =
          await import('../protocol/reactionStateApi');

        signal.throwIfAborted();

        const state = await createReactionStateApi()
          .getFollow(actor, target, signal);

        return state.following;
      },
      publish
    );

    function visibilityChanged() {
      refresh.setVisible(
        document.visibilityState === 'visible'
      );
    }

    document.addEventListener(
      'visibilitychange',
      visibilityChanged
    );

    visibilityChanged();

    return () => {
      active = false;

      document.removeEventListener(
        'visibilitychange',
        visibilityChanged
      );

      refresh.stop();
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
