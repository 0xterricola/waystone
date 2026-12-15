import { castRemovalKey } from '../protocol/castRemoval';

export interface DeletionDraft {
  readonly actor: string;
  readonly authorization: object;
  readonly target: {
    readonly fid: string;
    readonly hash: string;
  };
  readonly parent?: {
    readonly fid: string;
    readonly hash: string;
  };
  readonly text: string;
}

export interface DeletionContext {
  readonly actor: string | null;
  readonly authorization: object | null;
  readonly connected: boolean;
  readonly phase: string;
  readonly busy: unknown;
  readonly paused: boolean;
}

export function ownsDeletionTarget(
  target: { fid: number; hash: string } | null,
  actor: string | null
): boolean {
  return !!target &&
    Number.isSafeInteger(target.fid) &&
    String(target.fid) === actor &&
    /^0x[0-9a-f]{40}$/i.test(target.hash) &&
    castRemovalKey(target.fid, target.hash) !== null;
}

export function createDeletionDraft(
  target: {
    fid: number;
    hash: string;
    text: string;
    parent?: { fid: number; hash: string };
  },
  actor: string,
  authorization: object
): DeletionDraft {
  if (!ownsDeletionTarget(target, actor)) {
    throw new Error('Cannot delete another account’s cast');
  }

  const parentKey = target.parent
    ? castRemovalKey(target.parent.fid, target.parent.hash)
    : null;

  const targetKey = castRemovalKey(target.fid, target.hash);

  const parent = parentKey && parentKey !== targetKey
    ? Object.freeze({
        fid: parentKey.split(':')[0],
        hash: parentKey.split(':')[1]
      })
    : undefined;

  return Object.freeze({
    ...(parent ? { parent } : {}),
    actor,
    authorization,
    target: Object.freeze({
      fid: String(target.fid),
      hash: target.hash.toLowerCase()
    }),
    text: target.text
  });
}

export function canConfirmDeletion(
  draft: DeletionDraft,
  context: DeletionContext
): boolean {
  return !context.paused &&
    !context.busy &&
    context.connected &&
    context.phase === 'active' &&
    context.actor === draft.actor &&
    context.authorization === draft.authorization &&
    draft.target.fid === draft.actor &&
    castRemovalKey(draft.target.fid, draft.target.hash) !== null;
}

export function moveDeletionSelection(
  direction: 'next' | 'previous'
): number {
  return direction === 'next' ? 1 : 0;
}
