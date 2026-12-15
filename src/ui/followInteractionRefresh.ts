import {
  createEngagementRefresh
} from '../protocol/engagementRefresh';

import type {
  FollowInteractionStatus
} from './followInteraction';

export function createFollowInteractionRefresh(
  read: (signal: AbortSignal) => Promise<boolean>,
  publish: (status: FollowInteractionStatus) => void
) {
  let visible = false;
  let stopped = false;

  const refresh = createEngagementRefresh<boolean>({
    async read(signal) {
      signal.throwIfAborted();

      publish('loading');

      const following = await read(signal);

      signal.throwIfAborted();

      if (typeof following !== 'boolean') {
        throw new Error('Invalid relationship state');
      }

      return following;
    },

    onResult(following) {
      publish(
        following ? 'following' : 'not-following'
      );
    },

    onError() {
      publish('unavailable');
    }
  });

  function setVisible(value: boolean): void {
    if (stopped || visible === value) return;

    visible = value;

    if (!visible) {
      refresh.setActive(false);
      publish('loading');
      return;
    }

    refresh.setActive(true);
  }

  function stop(): void {
    if (stopped) return;

    stopped = true;
    refresh.stop();
  }

  return Object.freeze({ setVisible, stop });
}
