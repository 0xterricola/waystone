import {
  MAX_REPLY_BYTES,
  validateReplyText
} from '../protocol/replyMessage';

export interface ReplyDraft {
  readonly kind: 'reply';
  readonly authorization: object;
  readonly parent: {
    readonly fid: string;
    readonly hash: string;
  };
  readonly parentText: string;
  readonly actor: string;
  readonly text: string;
}

export function createReplyDraft(
  parent: { fid: string; hash: string; text: string },
  actor: string,
  authorization: object
): ReplyDraft {
  return Object.freeze({
    kind: 'reply',
    authorization,
    parent: Object.freeze({
      fid: parent.fid,
      hash: parent.hash.toLowerCase()
    }),
    parentText: parent.text,
    actor,
    text: ''
  });
}

export interface OriginalCastDraft {
  readonly kind: 'original';
  readonly authorization: object;
  readonly actor: string;
  readonly text: string;
}

export type CastDraft = ReplyDraft | OriginalCastDraft;

export function createOriginalCastDraft(
  actor: string,
  authorization: object
): OriginalCastDraft {
  return Object.freeze({
    kind: 'original',
    authorization,
    actor,
    text: ''
  });
}

export function inspectReplyText(text: string) {
  const bytes = new TextEncoder().encode(text).length;

  try {
    validateReplyText(text);

    return {
      bytes,
      remaining: MAX_REPLY_BYTES - bytes,
      valid: true,
      error: ''
    };
  } catch (error) {
    return {
      bytes,
      remaining: MAX_REPLY_BYTES - bytes,
      valid: false,
      error: error instanceof Error
        ? error.message
        : 'Invalid reply text'
    };
  }
}

export function canSubmitReply(
  draft: CastDraft,
  context: {
    phase: string;
    connected: boolean;
    actor: string | null;
    authorization: object | null;
    busy: unknown;
    paused: boolean;
  }
): boolean {
  return !context.paused &&
    !context.busy &&
    context.connected &&
    context.phase === 'active' &&
    context.actor === draft.actor &&
    context.authorization !== null &&
    context.authorization === draft.authorization &&
    inspectReplyText(draft.text).valid;
}

export function moveReplySelection(
  current: number,
  direction: 'next' | 'previous'
): number {
  return Math.max(0, Math.min(
    2,
    current + (direction === 'next' ? 1 : -1)
  ));
}
