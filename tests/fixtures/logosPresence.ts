import { createSessionKey } from '../../src/auth/identity';
import { createTavernAuthorization } from '../../src/tavern/authorization';
import {
  encodeTavernCredential,
  verifyTavernCredential
} from '../../src/tavern/credential';
import { createTavernPresenceEngine } from '../../src/tavern/presenceEngine';
import { createLogosBackend } from '../../src/tavern/logosBackend';
import { resolveLogosExperiment } from '../../src/tavern/logosExperiment';

async function createParticipant(fid: string, address: string) {
  const config = resolveLogosExperiment(
    import.meta.env.DEV,
    address
  );

  if (!config) throw Error('Experimental transport unavailable');

  const controller = new AbortController();
  const key = await createSessionKey();
  const now = Date.now();

  const bytes = encodeTavernCredential({
    network: 'hypersnap',
    fid,
    publicKey: key.publicKey,
    joinId: key.challenge,
    issuedAt: now,
    expiresAt: now + 180_000,
    proof: '0x' + 'ab'.repeat(20),
    signature: '0x' + 'cd'.repeat(65)
  }, now);

  // Synthetic ownership verification for local testing only.
  // Session signing and presence verification remain real.
  const credential = await verifyTavernCredential(
    bytes,
    async c => c,
    controller.signal,
    Date.now
  );

  const authorization = createTavernAuthorization(
    credential,
    key.privateKey,
    bytes,
    {
      signal: controller.signal,
      isCurrent: () => !controller.signal.aborted,
      clock: Date.now
    }
  );

  return createTavernPresenceEngine({
    authorization,
    backend: createLogosBackend(config),
    signal: controller.signal,
    isCurrent: () => !controller.signal.aborted,
    receiverOptions: {
      hypersnap: async c => c,
      farcaster: async c => c
    }
  });
}

let engine: Awaited<
  ReturnType<typeof createParticipant>
> | undefined;

Object.assign(window, {
  logosPresence: {
    async start(fid: string, address: string) {
      if (engine) throw Error('Already initialized');

      engine = await createParticipant(fid, address);
      await engine.start();

      return engine.getSnapshot();
    },

    snapshot() {
      return engine?.getSnapshot();
    },

    async send(text: string) {
      if (!engine) throw Error('Not initialized');

      return engine.sendConversation(text);
    },

    async leave() {
      return engine?.leave();
    },

    async close() {
      await engine?.close();
    }
  }
});
