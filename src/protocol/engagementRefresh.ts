export const ENGAGEMENT_INITIAL_DELAY_MS = 350;
export const ENGAGEMENT_REFRESH_MS = 20_000;
export const ENGAGEMENT_INVALIDATION_MS = 750;

type Schedule = (
  callback: () => void,
  delay: number
) => () => void;

interface RefreshOptions<T> {
  read: (signal: AbortSignal) => Promise<T>;
  onResult: (result: T) => void;
  onError: () => void;
  schedule?: Schedule;
}

export interface EngagementRefresh {
  setActive(active: boolean): void;
  invalidate(): void;
  stop(): void;
}

const defaultSchedule: Schedule = (callback, delay) => {
  const timer = setTimeout(callback, delay);
  return () => clearTimeout(timer);
};

export function createEngagementRefresh<T>(
  options: RefreshOptions<T>
): EngagementRefresh {
  const schedule = options.schedule ?? defaultSchedule;

  let active = false;
  let stopped = false;
  let activated = false;
  let invalidated = false;
  let scheduledInvalidation = false;
  let cancelTimer: (() => void) | null = null;
  let flight: AbortController | null = null;

  function clearTimer() {
    cancelTimer?.();
    cancelTimer = null;
    scheduledInvalidation = false;
  }

  function queue(
    delay: number,
    invalidation = false
  ) {
    if (!active || stopped || flight || cancelTimer) return;

    scheduledInvalidation = invalidation;

    cancelTimer = schedule(() => {
      cancelTimer = null;
      scheduledInvalidation = false;
      void run();
    }, delay);
  }

  async function run() {
    if (!active || stopped || flight) return;

    const controller = new AbortController();
    flight = controller;
    invalidated = false;

    try {
      const result = await options.read(controller.signal);

      if (!controller.signal.aborted &&
          active && !stopped && !invalidated) {
        options.onResult(result);
      }
    } catch {
      if (!controller.signal.aborted &&
          active && !stopped && !invalidated) {
        options.onError();
      }
    } finally {
      flight = null;

      const refreshPending = invalidated;
      invalidated = false;

      if (active && !stopped) {
        if (refreshPending) {
          queue(ENGAGEMENT_INVALIDATION_MS, true);
        } else {
          queue(
            controller.signal.aborted
              ? 0
              : ENGAGEMENT_REFRESH_MS
          );
        }
      }
    }
  }

  return {
    setActive(next) {
      if (stopped || next === active) return;

      active = next;

      if (!active) {
        clearTimer();
        flight?.abort();
        return;
      }

      const delay = activated
        ? 0
        : ENGAGEMENT_INITIAL_DELAY_MS;

      activated = true;
      queue(delay);
    },

    invalidate() {
      if (!active || stopped) return;

      if (flight) {
        invalidated = true;
        return;
      }

      if (scheduledInvalidation) return;

      clearTimer();
      queue(ENGAGEMENT_INVALIDATION_MS, true);
    },

    stop() {
      stopped = true;
      active = false;
      clearTimer();
      flight?.abort();
    }
  };
}
