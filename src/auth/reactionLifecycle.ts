export type ReactionPhase =
  | 'disabled'
  | 'authorizing'
  | 'registering'
  | 'active'
  | 'uncertain'
  | 'revoking'
  | 'closed';

export interface ReactionLifecycle {
  readonly phase: ReactionPhase;
  readonly generation: number;
  readonly expiresAt: number | null;
}

export type LifecycleEvent =
  | { type: 'begin' }
  | { type: 'dispatch'; generation: number }
  | {
      type: 'confirm';
      generation: number;
      expiresAt: number;
      now: number;
    }
  | { type: 'fail'; generation: number }
  | { type: 'revoke'; generation: number }
  | { type: 'removed'; generation: number }
  | { type: 'expire'; now: number }
  | { type: 'abandon'; generation: number };

const MAX_LOCAL_LIFETIME = 3600_000;

export function initialReactionLifecycle(): ReactionLifecycle {
  return Object.freeze({
    phase: 'disabled',
    generation: 0,
    expiresAt: null
  });
}

function transition(
  state: ReactionLifecycle,
  phase: ReactionPhase,
  expiresAt: number | null = null
): ReactionLifecycle {
  return Object.freeze({
    phase,
    generation: state.generation,
    expiresAt
  });
}

export function canPublishReaction(
  state: ReactionLifecycle,
  now: number
): boolean {
  return state.phase === 'active' &&
    Number.isSafeInteger(now) &&
    now >= 0 &&
    state.expiresAt !== null &&
    Number.isSafeInteger(state.expiresAt) &&
    state.expiresAt > now;
}

export function advanceReactionLifecycle(
  state: ReactionLifecycle,
  event: LifecycleEvent
): ReactionLifecycle {
  if (
    'generation' in event &&
    event.generation !== state.generation
  ) {
    return state;
  }

  switch (event.type) {
    case 'begin':
      if (
        state.phase !== 'disabled' &&
        state.phase !== 'closed'
      ) {
        throw new Error('Authorization already pending or active');
      }

      if (state.generation >= Number.MAX_SAFE_INTEGER) {
        throw new Error('Authorization generation exhausted');
      }

      return Object.freeze({
        phase: 'authorizing',
        generation: state.generation + 1,
        expiresAt: null
      });

    case 'dispatch':
      if (state.phase !== 'authorizing') {
        throw new Error('Invalid registration dispatch');
      }

      return transition(state, 'registering');

    case 'confirm':
      if (state.phase !== 'registering') {
        throw new Error('Invalid registration confirmation');
      }

      if (
        !Number.isSafeInteger(event.now) ||
        event.now < 0 ||
        !Number.isSafeInteger(event.expiresAt) ||
        event.expiresAt <= event.now ||
        event.expiresAt - event.now > MAX_LOCAL_LIFETIME
      ) {
        throw new Error('Invalid local authorization lifetime');
      }

      return transition(
        state, 'active', event.expiresAt
      );

    case 'fail':
      if (state.phase === 'authorizing') {
        return transition(state, 'closed');
      }

      if (
        state.phase === 'registering' ||
        state.phase === 'revoking' ||
        state.phase === 'active'
      ) {
        return transition(state, 'uncertain');
      }

      return state;

    case 'revoke':
      if (
        state.phase !== 'active' &&
        state.phase !== 'uncertain'
      ) {
        throw new Error('Invalid revocation transition');
      }

      return transition(state, 'revoking');

    case 'removed':
      if (state.phase !== 'revoking') {
        throw new Error('Invalid removal confirmation');
      }

      return transition(state, 'closed');

    case 'expire':
      if (
        state.phase === 'active' &&
        !canPublishReaction(state, event.now)
      ) {
        return transition(state, 'uncertain');
      }

      return state;

    case 'abandon':
      if (
        state.phase !== 'authorizing' &&
        state.phase !== 'uncertain'
      ) {
        throw new Error('Invalid local abandonment');
      }

      // Uncertain remote state must continue blocking
      // replacement registration even after local disposal.
      return state.phase === 'uncertain'
        ? state
        : transition(state, 'closed');

    default:
      throw new Error('Unsupported lifecycle event');
  }
}
