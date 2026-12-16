import {
  createSessionKey
} from '../../src/auth/identity';

import {
  resolveLogosExperiment
} from '../../src/tavern/logosExperiment';

import {
  createLogosBackend
} from '../../src/tavern/logosBackend';

import {
  createWorldLogosTransport
} from '../../src/world/logosTransport';

import {
  createWorldTransport
} from '../../src/world/transport';

import {
  encodeWorldCredential,
  verifyWorldCredential
} from '../../src/world/credential';

import {
  createWorldAuthorization
} from '../../src/world/authorization';

import {
  createWorldSyncEngine
} from '../../src/world/syncEngine';

import {
  createWorldDestinationPolicy,
  atlasDestination,
  personalDestination,
  type WorldDestination
} from '../../src/world/destination';

let engine:
  ReturnType<typeof createWorldSyncEngine> | null =
    null;

let controller: AbortController | null = null;

let probe:
  ReturnType<typeof createWorldTransport> | null =
    null;

let receivedFrames = 0;
let probeFrames = 0;
let foreignFrames = 0;
let probeWorldFrames = 0;

function config(endpoint: string) {
  const resolved = resolveLogosExperiment(
    import.meta.env.DEV,
    endpoint
  );

  if (!resolved) {
    throw new Error('Native experiment unavailable');
  }

  return resolved;
}

function destination(name: string): WorldDestination {
  if (name === 'atlas') {
    return atlasDestination();
  }

  if (name === 'personal') {
    return personalDestination({
      network: 'farcaster',
      fid: '42'
    });
  }

  throw new Error('Unknown test destination');
}

async function start(
  endpoint: string,
  fid: string,
  location: string
) {
  if (engine || probe) {
    throw new Error('Fixture already participating');
  }

  controller = new AbortController();

  const signal = controller.signal;
  const key = await createSessionKey();

  const now = Date.now();

  // Synthetic ownership only.
  // Actual ephemeral ECDSA session keys and signatures.
  const bytes = encodeWorldCredential({
    network: 'hypersnap',
    fid,
    publicKey: key.publicKey,
    joinId: key.challenge,
    issuedAt: now,
    expiresAt: now + 180000,
    proof: '0x' + 'ab'.repeat(20),
    signature: '0x' + 'cd'.repeat(65)
  }, now);

  const verifyOwnership =
    async <T,>(credential: T) => credential;

  const credential = await verifyWorldCredential(
    bytes,
    verifyOwnership,
    signal
  );

  const policy =
    await createWorldDestinationPolicy();

  const authorization =
    await createWorldAuthorization(
      credential,
      key.privateKey,
      bytes,
      {
        policy,
        clock: Date.now,
        signal,
        isCurrent: () => !signal.aborted
      }
    );

  const native =
    createWorldLogosTransport(config(endpoint));

  engine = createWorldSyncEngine({
    authorization,
    verifyOwnership,
    policy,
    signal,
    isCurrent: () => !signal.aborted,

    transport: {
      connect(receive, signal, onConnectionLost) {
        return native.connect(payload => {
          receivedFrames++;

          try {
            const frame = JSON.parse(
              new TextDecoder().decode(payload)
            );

            if (
              !Array.isArray(frame) ||
              frame[0] !== 'waystone:world:location-frame'
            ) {
              foreignFrames++;
            }
          } catch {
            foreignFrames++;
          }

          receive(payload);
        }, signal, onConnectionLost);
      },

      send: native.send,
      close: native.close
    }
  });

  await engine.start(destination(location));

  return {
    fid,
    joinId: credential.joinId,
    publicKey: credential.publicKey
  };
}

async function startTavernProbe(endpoint: string) {
  if (engine || probe) {
    throw new Error('Fixture already participating');
  }

  controller = new AbortController();

  probe = createWorldTransport(
    createLogosBackend(config(endpoint))
  );

  await probe.connect(
    payload => {
      probeFrames++;

      try {
        const frame = JSON.parse(
          new TextDecoder().decode(payload)
        );

        if (
          Array.isArray(frame) &&
          frame[0] === 'waystone:world:location-frame'
        ) {
          probeWorldFrames++;
        }
      } catch {
        // Non-JSON probe traffic is expected.
      }
    },
    controller.signal
  );
}

async function sendTavernProbe() {
  if (!probe || !controller) {
    throw new Error('Tavern probe unavailable');
  }

  return probe.send(
    new TextEncoder().encode(
      'waystone-native-topic-isolation-probe'
    ),
    controller.signal
  );
}

Object.assign(window, {
  worldTest: {
    start,
    startTavernProbe,
    sendTavernProbe,

    snapshot() {
      return {
        ...engine?.getSnapshot(),
        receivedFrames,
        probeFrames,
        foreignFrames,
        probeWorldFrames
      };
    },

    move(location: string) {
      if (!engine) {
        throw new Error('World engine unavailable');
      }

      engine.setDestination(
        destination(location)
      );
    },

    leave() {
      return engine?.leave();
    },

    async close() {
      try {
        await engine?.close();
        await probe?.close();
      } finally {
        controller?.abort();
      }
    }
  }
});
