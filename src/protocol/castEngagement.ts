export interface CastEngagement {
  readonly likes: number;
  readonly replies: number;
  readonly recasts: number;
}

export interface EngagementTarget {
  readonly fid: number;
  readonly hash: string;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' ||
      Array.isArray(value)) {
    throw new Error('Invalid engagement response');
  }

  return value as Record<string, unknown>;
}

function hashOf(value: unknown): string {
  if (typeof value !== 'string' ||
      !/^(0x)?[0-9a-f]{40}$/i.test(value)) {
    throw new Error('Invalid engagement hash');
  }

  return '0x' + value.replace(/^0x/i, '').toLowerCase();
}

function count(value: unknown): number {
  if (typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < 0) {
    throw new Error('Invalid engagement count');
  }

  return value;
}

export function engagementKey(
  target: EngagementTarget
): string {
  if (!Number.isSafeInteger(target.fid) || target.fid <= 0) {
    throw new Error('Invalid engagement author');
  }

  return `${target.fid}:${hashOf(target.hash)}`;
}

export function parseCastEngagement(
  payload: unknown,
  target: EngagementTarget
): CastEngagement | null {
  engagementKey(target);

  const response = record(payload);
  const casts = response.casts;

  if (!Array.isArray(casts) || casts.length > 1) {
    throw new Error('Invalid engagement result set');
  }

  // An omitted cast is unknown, not zero.
  if (casts.length === 0) return null;

  const cast = record(casts[0]);
  const author = record(cast.author);

  if (
    cast.object !== 'cast' ||
    hashOf(cast.hash) !== hashOf(target.hash) ||
    (
      author.fid !== target.fid &&
      author.fid !== String(target.fid)
    )
  ) {
    throw new Error('Engagement target mismatch');
  }

  const reactions = record(cast.reactions);
  const replies = record(cast.replies);

  return Object.freeze({
    likes: count(reactions.likes_count),
    recasts: count(reactions.recasts_count),
    replies: count(replies.count)
  });
}
