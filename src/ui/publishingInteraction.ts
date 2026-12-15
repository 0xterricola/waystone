import type { IdentityNetwork } from '../auth/identity';

interface PublishingContext {
  readonly network: IdentityNetwork;
  readonly phase: string;
  readonly connected: boolean;
  readonly actor: string | null;
  readonly authorization: object | null;
}

interface VisibleTarget {
  readonly network: string;
  readonly fid: number;
  readonly hash: string;
}

interface BoundTarget {
  readonly network: IdentityNetwork;
  readonly fid: string;
  readonly hash: string;
}

export interface PublishingInteraction {
  readonly network: IdentityNetwork;
  readonly actor: string;
  readonly authorization: object;
  readonly target: BoundTarget | null;
}

function snapshotTarget(
  target: VisibleTarget
): BoundTarget | undefined {
  if (
    (target.network !== 'hypersnap' &&
      target.network !== 'farcaster') ||
    !Number.isSafeInteger(target.fid) ||
    target.fid <= 0 ||
    typeof target.hash !== 'string' ||
    !/^0x[0-9a-fA-F]{40}$/.test(target.hash)
  ) {
    return undefined;
  }

  return Object.freeze({
    network: target.network,
    fid: String(target.fid),
    hash: target.hash.toLowerCase()
  });
}

export function capturePublishingInteraction(
  context: PublishingContext,
  target: VisibleTarget | null
): PublishingInteraction | null {
  if (
    context.network !== 'hypersnap' ||
    context.phase !== 'active' ||
    !context.connected ||
    !context.actor ||
    !/^[1-9][0-9]{0,19}$/.test(context.actor) ||
    BigInt(context.actor) > 18446744073709551615n ||
    !context.authorization
  ) {
    return null;
  }

  const snapshot = target
    ? snapshotTarget(target)
    : null;

  if (snapshot === undefined) return null;

  return Object.freeze({
    network: context.network,
    actor: context.actor,
    authorization: context.authorization,
    target: snapshot
  });
}

export function isPublishingInteractionCurrent(
  binding: PublishingInteraction | null,
  context: PublishingContext,
  target: VisibleTarget | null
): boolean {
  if (!binding) return false;

  const current = capturePublishingInteraction(
    context, target
  );

  if (
    !current ||
    current.network !== binding.network ||
    current.actor !== binding.actor ||
    current.authorization !== binding.authorization
  ) {
    return false;
  }

  if (!binding.target || !current.target) {
    return binding.target === current.target;
  }

  return (
    binding.target.network === current.target.network &&
    binding.target.fid === current.target.fid &&
    binding.target.hash === current.target.hash
  );
}

export function canPublishToInteractionTarget(
  binding: PublishingInteraction | null
): boolean {
  return !!binding?.target &&
    binding.target.network === binding.network;
}
