import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/tavern/transport.ts';
      export * from './src/tavern/wakuBackend.ts';
      export * from './src/tavern/credential.ts';
      export * from './src/tavern/presenceStatement.ts';
      export * from './src/tavern/presenceFrame.ts';
      export * from './src/tavern/playerRegistry.ts';
      export * from './src/auth/identity.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
  logLevel: 'silent'
});

const {
  TavernCleanupError,
  createTavernTransport,
  createWakuBackend,
  createSessionKey,
  encodeTavernCredential,
  verifyTavernCredential,
  verifyAuthenticatedPresence,
  signPresenceStatement,
  encodeTavernPresenceFrame,
  verifyTavernPresenceFrame,
  createTavernPlayerRegistry
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

test('Transport preserves initialization cleanup failures',
  async () => {
    const failure = new TavernCleanupError([
      new Error('Synthetic cleanup failure')
    ]);

    const transport = createTavernTransport({
      async open() {
        throw failure;
      }
    }, () => {});

    await assert.rejects(
      transport.connect(),
      error => error === failure
    );

    await assert.rejects(
      transport.close(),
      error => error === failure
    );

    await assert.rejects(
      transport.close(),
      error => error === failure
    );
  }
);

test('Ordinary initialization failure remains recoverable',
  async () => {
    const transport = createTavernTransport({
      async open() {
        throw new Error('Synthetic initialization failure');
      }
    }, () => {});

    await assert.rejects(transport.connect());
    await transport.close();
  }
);

test('Waku partial startup cannot claim confirmed cleanup',
  async () => {
    let stops = 0;

    const backend = createWakuBackend(async () => ({
      async createLightNode() {
        return {
          libp2p: { status: 'started' },

          async start() {
            throw new Error('Partial startup');
          },

          async stop() {
            // Simulates the SDK's guarded no-op.
            stops++;
          }
        };
      }
    }));

    const transport = createTavernTransport(
      backend,
      () => {}
    );

    await assert.rejects(
      transport.connect(),
      TavernCleanupError
    );

    await assert.rejects(
      transport.close(),
      TavernCleanupError
    );

    assert.equal(stops, 1);
  }
);

test('Waku failed shutdown poisons the transport lifecycle',
  async () => {
    const backend = createWakuBackend(async () => ({
      Protocols: {
        LightPush: 'lightpush',
        Filter: 'filter'
      },

      async createLightNode() {
        return {
          libp2p: { status: 'started' },

          async start() {},

          isStarted() { return true; },

          async waitForPeers() {
            throw new Error('Discovery failed');
          },

          async stop() {
            throw new Error('Shutdown failed');
          }
        };
      }
    }));

    const transport = createTavernTransport(
      backend,
      () => {}
    );

    await assert.rejects(
      transport.connect(),
      TavernCleanupError
    );

    await assert.rejects(
      transport.close(),
      TavernCleanupError
    );
  }
);

test('Copied credential branding cannot bypass verification',
  async () => {
    const now = 1800000000000;
    const clock = () => now;
    const signal = new AbortController().signal;
    const key = await createSessionKey();

    const bytes = encodeTavernCredential({
      network: 'hypersnap',
      fid: '21024',
      publicKey: key.publicKey,
      joinId: key.challenge,
      issuedAt: now,
      expiresAt: now + 120_000,
      proof: '0x' + 'ab'.repeat(20),
      signature: '0x' + 'cd'.repeat(65)
    }, now);

    // Synthetic ownership; real P-256 signing.
    const ownership = async c => c;

    const credential = await verifyTavernCredential(
      bytes, ownership, signal, clock
    );

    const statement = await signPresenceStatement({
      network: credential.network,
      fid: credential.fid,
      publicKey: credential.publicKey,
      joinId: credential.joinId,
      credentialDigest: credential.credentialDigest,
      sequence: 0,
      issuedAt: now,
      expiresAt: now + 60_000,
      kind: 'join'
    }, key.privateKey, now);

    await verifyAuthenticatedPresence(
      statement, credential, signal, clock
    );

    await assert.rejects(
      verifyAuthenticatedPresence(
        statement,
        { ...credential },
        signal,
        clock
      ),
      /Unverified Tavern credential/
    );

    const frame = await verifyTavernPresenceFrame(
      encodeTavernPresenceFrame(bytes, statement),
      ownership,
      signal,
      clock
    );

    const registry = createTavernPlayerRegistry({ clock });

    assert.equal(
      registry.apply({ ...frame }),
      'binding-mismatch'
    );

    assert.equal(registry.getPlayers().length, 0);
    assert.equal(registry.apply(frame), 'accepted');

    registry.close();
  }
);
