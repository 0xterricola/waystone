import type {
  PlayerIdentity
} from '../auth/identity';

import {
  atlasDestination,
  personalDestination,
  publicCartridgeDestination,
  type WorldDestination
} from './destination';

type PublicCartridge = Parameters<
  typeof publicCartridgeDestination
>[0];

export type WorldNavigation =
  | Readonly<{ kind: 'atlas' }>
  | Readonly<{
      kind: 'cartridge';
      cartridge: PublicCartridge;
    }>
  | Readonly<{
      kind: 'personal';
      identity: PlayerIdentity;
    }>
  | Readonly<{
      kind:
        | 'live'
        | 'tavern'
        | 'title';
    }>
  | Readonly<{
      kind:
        | 'inventory'
        | 'exchange'
        | 'menu';
    }>;

export type WorldNavigationResolution =
  | Readonly<{
      kind: 'destination';
      destination: WorldDestination;
    }>
  | Readonly<{ kind: 'retain' }>
  | Readonly<{ kind: 'leave' }>;

const RETAIN = Object.freeze({
  kind: 'retain' as const
});

const LEAVE = Object.freeze({
  kind: 'leave' as const
});

function resolved(
  destination: WorldDestination
): WorldNavigationResolution {
  return Object.freeze({
    kind: 'destination',
    destination
  });
}

export async function resolveWorldNavigation(
  navigation: WorldNavigation
): Promise<WorldNavigationResolution> {
  switch (navigation.kind) {
    case 'atlas':
      return resolved(atlasDestination());

    case 'personal':
      return resolved(
        personalDestination({
          network: navigation.identity.network,
          fid: navigation.identity.fid
        })
      );

    case 'cartridge': {
      const destination =
        await publicCartridgeDestination(
          navigation.cartridge
        );

      return destination
        ? resolved(destination)
        : LEAVE;
    }

    case 'inventory':
    case 'exchange':
    case 'menu':
      return RETAIN;

    case 'live':
    case 'tavern':
    case 'title':
      return LEAVE;

    default:
      return LEAVE;
  }
}

// Only the latest navigation resolution may be applied.
// Slow cartridge hashing cannot overwrite newer navigation.
export function createWorldNavigationResolver() {
  let generation = 0;
  let closed = false;

  async function resolve(
    navigation: WorldNavigation
  ): Promise<WorldNavigationResolution | null> {
    if (closed) return null;

    const request = ++generation;

    try {
      const result =
        await resolveWorldNavigation(navigation);

      if (
        closed ||
        request !== generation
      ) {
        return null;
      }

      return result;
    } catch {
      return closed || request !== generation
        ? null
        : LEAVE;
    }
  }

  function invalidate(): void {
    generation++;
  }

  function close(): void {
    closed = true;
    invalidate();
  }

  return Object.freeze({
    resolve,
    invalidate,
    close
  });
}
