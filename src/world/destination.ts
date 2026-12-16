import {
  identityId,
  type PlayerIdentity
} from '../auth/identity';

import {
  cartridgeIdentity,
  parseCartridge,
  getExchangeCatalog,
  type Cartridge
} from '../cartridges/cartridge';

import {
  MAX_WORLD_DESTINATION_BYTES
} from './protocol';

export type WorldDestination =
  | Readonly<{ kind: 'atlas' }>
  | Readonly<{
      kind: 'cartridge';
      digest: string;
    }>
  | Readonly<{
      kind: 'personal';
      network: PlayerIdentity['network'];
      fid: string;
    }>;

const encoder = new TextEncoder();

export function encodeDestination(
  destination: WorldDestination
): string {
  let fields: readonly unknown[];

  switch (destination.kind) {
    case 'atlas':
      fields = ['atlas'];
      break;

    case 'cartridge':
      if (
        typeof destination.digest !== 'string' ||
        !/^[0-9a-f]{64}$/.test(destination.digest)
      ) {
        throw new Error('Invalid cartridge destination');
      }

      fields = [
        'cartridge',
        destination.digest
      ];
      break;

    case 'personal':
      identityId(destination);

      fields = [
        'personal',
        destination.network,
        destination.fid
      ];
      break;

    default:
      throw new Error('Unknown world destination');
  }

  const value = JSON.stringify(fields);

  if (
    encoder.encode(value).byteLength >
      MAX_WORLD_DESTINATION_BYTES
  ) {
    throw new Error('World destination exceeds limit');
  }

  return value;
}

export function decodeDestination(
  value: unknown
): WorldDestination {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    encoder.encode(value).byteLength >
      MAX_WORLD_DESTINATION_BYTES
  ) {
    throw new Error('Invalid world destination encoding');
  }

  const fields: unknown = JSON.parse(value);

  if (!Array.isArray(fields)) {
    throw new Error('Invalid world destination structure');
  }

  let destination: WorldDestination;

  if (
    fields[0] === 'atlas' &&
    fields.length === 1
  ) {
    destination = { kind: 'atlas' };
  } else if (
    fields[0] === 'cartridge' &&
    fields.length === 2 &&
    typeof fields[1] === 'string'
  ) {
    destination = {
      kind: 'cartridge',
      digest: fields[1]
    };
  } else if (
    fields[0] === 'personal' &&
    fields.length === 3 &&
    (
      fields[1] === 'farcaster' ||
      fields[1] === 'hypersnap'
    ) &&
    typeof fields[2] === 'string'
  ) {
    destination = {
      kind: 'personal',
      network: fields[1],
      fid: fields[2]
    };
  } else {
    throw new Error('Unknown world destination structure');
  }

  if (encodeDestination(destination) !== value) {
    throw new Error('Noncanonical world destination');
  }

  return Object.freeze(destination);
}

export function atlasDestination(): WorldDestination {
  return Object.freeze({ kind: 'atlas' });
}

export function personalDestination(
  identity: PlayerIdentity
): WorldDestination {
  identityId(identity);

  return Object.freeze({
    kind: 'personal',
    network: identity.network,
    fid: identity.fid
  });
}

async function digestCartridge(
  identity: string
): Promise<string> {
  const bytes = encoder.encode(JSON.stringify([
    'waystone:world:cartridge',
    1,
    identity
  ]));

  const digest = new Uint8Array(
    await crypto.subtle.digest(
      'SHA-256',
      bytes
    )
  );

  return Array.from(
    digest,
    byte => byte.toString(16).padStart(2, '0')
  ).join('');
}

/**
 * Only bundled public catalog identities are eligible.
 *
 * Local cartridge metadata, custom account lists,
 * import URLs and display names are never published.
 */
export async function publicCartridgeDestination(
  cartridge: Cartridge
): Promise<WorldDestination | null> {
  const identity = cartridgeIdentity(
    parseCartridge(cartridge)
  );

  const eligible = getExchangeCatalog().some(
    candidate =>
      cartridgeIdentity(candidate) === identity
  );

  if (!eligible) return null;

  return Object.freeze({
    kind: 'cartridge',
    digest: await digestCartridge(identity)
  });
}

/**
 * Structural validity alone does not establish
 * that a destination is eligible for multiplayer.
 */
export async function createWorldDestinationPolicy() {
  const publicDigests = new Set(
    await Promise.all(
      getExchangeCatalog().map(
        candidate =>
          digestCartridge(
            cartridgeIdentity(candidate)
          )
      )
    )
  );

  function allows(
    destination: WorldDestination
  ): boolean {
    try {
      encodeDestination(destination);

      return destination.kind !== 'cartridge' ||
        publicDigests.has(destination.digest);
    } catch {
      return false;
    }
  }

  return Object.freeze({ allows });
}

export function sameDestination(
  a: WorldDestination,
  b: WorldDestination
): boolean {
  return encodeDestination(a) ===
    encodeDestination(b);
}
