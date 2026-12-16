import { EphemeralStorage } from './ephemeralStorage';
import { abortable } from './abortable';
import { WALLETCONNECT_OPTIONS } from './walletConnectConfig';

import {
  signInHypersnap,
  type HypersnapSession,
  type WalletProvider
} from './hypersnap';

export async function createWalletConnectProvider(
  storage = new EphemeralStorage()
) {
  const { UniversalProvider } =
    await import('@walletconnect/universal-provider');

  return UniversalProvider.init({
    projectId: WALLETCONNECT_OPTIONS.projectId,
    metadata: WALLETCONNECT_OPTIONS.metadata,
    storage,
    customStoragePrefix: `waystone-${crypto.randomUUID()}`,
    telemetryEnabled: false
  });
}

type Provider = Awaited<
  ReturnType<typeof createWalletConnectProvider>
>;

const LOGIN_TIMEOUT = 5 * 60_000;
const CLEANUP_TIMEOUT = 5_000;

let pairingActive = false;

async function boundedCleanup(
  operation: () => Promise<unknown>
): Promise<void> {
  await abortable(
    Promise.resolve().then(operation),
    AbortSignal.timeout(CLEANUP_TIMEOUT)
  );
}

async function disposeProvider(
  provider: Provider,
  storage: EphemeralStorage
): Promise<void> {
  let failed = false;

  try {
    if (provider.session) {
      try {
        await boundedCleanup(() => provider.disconnect());
      } catch {
        failed = true;
      }
    }

    try {
      await boundedCleanup(() =>
        provider.cleanupPendingPairings({
          deletePairings: true
        })
      );
    } catch {
      failed = true;
    }
  } finally {
    storage.dispose();

    provider.client.core.heartbeat.stop();

    try {
      await boundedCleanup(() =>
        provider.client.core.relayer.transportClose()
      );
    } catch {
      failed = true;
    }
  }

  if (failed) {
    throw new Error('Wallet connection cleanup failed');
  }
}

type WalletMethod =
  | 'personal_sign'
  | 'eth_signTypedData_v4';

async function withRestrictedWallet<T>(
  permittedMethod: WalletMethod,
  signal: AbortSignal,
  onUri: (uri: string) => void,
  operation: (
    wallet: WalletProvider,
    signal: AbortSignal
  ) => Promise<T>
): Promise<T> {
  signal.throwIfAborted();

  if (pairingActive) {
    throw new Error('Wallet pairing already active');
  }

  pairingActive = true;

  const storage = new EphemeralStorage();

  const loginSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(LOGIN_TIMEOUT)
  ]);

  let provider: Provider | undefined;
  let cleanup: Promise<void> | undefined;
  let finished = false;

  const dispose = (instance: Provider) => {
    cleanup ??= disposeProvider(instance, storage);
    return cleanup;
  };

  const displayUri = (uri: unknown) => {
    if (
      !finished &&
      !loginSignal.aborted &&
      typeof uri === 'string' &&
      uri.startsWith('wc:') &&
      uri.length <= 4096
    ) {
      onUri(uri);
    }
  };

  try {
    const initialization =
      createWalletConnectProvider(storage);

    void initialization.then(
      instance => {
        if (finished || loginSignal.aborted) {
          void dispose(instance).catch(() => {});
        }
      },
      () => {}
    );

    provider = await abortable(
      initialization,
      loginSignal
    );

    loginSignal.throwIfAborted();

    const instance = provider;

    if (instance.session) {
      throw new Error('Unexpected restored wallet session');
    }

    instance.on('display_uri', displayUri);

    const pairing = instance.connect({
      namespaces: {
        eip155: {
          chains: ['eip155:1'],
          methods: [permittedMethod],
          events: []
        }
      }
    });

    void pairing.then(
      async session => {
        if (session &&
            (finished || loginSignal.aborted)) {
          storage.dispose();

          try {
            await boundedCleanup(() =>
              instance.disconnect()
            );
          } catch {
            // Remote termination is best effort.
          } finally {
            instance.client.core.heartbeat.stop();

            await boundedCleanup(() =>
              instance.client.core.relayer.transportClose()
            ).catch(() => {});
          }
        }
      },
      () => {}
    ).catch(() => {});

    const session = await abortable(
      pairing,
      loginSignal
    );

    loginSignal.throwIfAborted();

    if (!session) {
      throw new Error('Wallet pairing failed');
    }

    const namespace = session.namespaces.eip155;

    if (
      Object.keys(session.namespaces).length !== 1 ||
      !namespace ||
      namespace.methods.length !== 1 ||
      namespace.methods[0] !== permittedMethod ||
      namespace.events.length !== 0 ||
      namespace.chains?.some(
        chain => chain !== 'eip155:1'
      ) ||
      namespace.accounts.some(
        account =>
          !/^eip155:1:0x[0-9a-f]{40}$/i.test(account)
      )
    ) {
      throw new Error('Unexpected wallet permissions');
    }

    const account = namespace.accounts[0];

    if (!account) {
      throw new Error('No supported wallet account');
    }

    const address = account.split(':')[2];

    const wallet: WalletProvider = {
      async request({ method, params }) {
        loginSignal.throwIfAborted();

        if (method === 'eth_requestAccounts') {
          return [address];
        }

        if (method === 'eth_accounts') {
          const current = instance.session;
          const approved = current?.namespaces.eip155;

          if (
            !current ||
            current.topic !== session.topic ||
            !approved ||
            Object.keys(current.namespaces).length !== 1 ||
            approved.methods.length !== 1 ||
            approved.methods[0] !== permittedMethod ||
            approved.events.length !== 0 ||
            approved.chains?.some(
              chain => chain !== 'eip155:1'
            ) ||
            approved.accounts[0]?.toLowerCase() !==
              account.toLowerCase()
          ) {
            return [];
          }

          return [address];
        }

        const addressIndex =
          permittedMethod === 'personal_sign' ? 1 : 0;

        if (
          method !== permittedMethod ||
          !params ||
          params.length !== 2 ||
          typeof params[0] !== 'string' ||
          typeof params[1] !== 'string' ||
          String(params[addressIndex]).toLowerCase() !==
            address.toLowerCase()
        ) {
          throw new Error('Unsupported wallet request');
        }

        const result = await abortable(
          instance.request({
            method,
            params
          }, 'eip155:1'),
          loginSignal
        );

        loginSignal.throwIfAborted();

        return result;
      }
    };

    const authenticated = await abortable(
      operation(wallet, loginSignal),
      loginSignal
    );

    loginSignal.throwIfAborted();

    await dispose(instance);

    loginSignal.throwIfAborted();

    return authenticated;
  } finally {
    finished = true;

    try {
      if (provider) {
        provider.removeListener(
          'display_uri',
          displayUri
        );

        await dispose(provider);
      }
    } finally {
      storage.dispose();
      pairingActive = false;
    }
  }
}

export async function signInWithWalletConnect(
  audience: string,
  signal: AbortSignal,
  onUri: (uri: string) => void
): Promise<HypersnapSession> {
  return withRestrictedWallet(
    'personal_sign',
    signal,
    onUri,
    (wallet, loginSignal) =>
      signInHypersnap(wallet, audience, loginSignal)
  );
}

export async function approveReactionKeyWithWalletConnect(
  input: import('./reactionAuthorization').AuthorizationInput,
  signal: AbortSignal,
  onUri: (uri: string) => void
) {
  signal.throwIfAborted();

  const snapshot = { ...input };

  const { approveReactionKey } =
    await import('./reactionWallet');

  signal.throwIfAborted();

  return withRestrictedWallet(
    'eth_signTypedData_v4',
    signal,
    onUri,
    (wallet, approvalSignal) =>
      approveReactionKey(
        wallet, snapshot, approvalSignal
      )
  );
}

export async function authorizeTavernWithWalletConnect(
  request: Parameters<
    typeof import('../tavern/hypersnapAuthorization')
      .authorizeHypersnapTavern
  >[1],
  onUri: (uri: string) => void
) {
  request.signal.throwIfAborted();

  if (
    request.publicDisclosureAccepted !== true ||
    request.identity.network !== 'hypersnap' ||
    request.sessionExpiresAt <= Date.now() ||
    request.isCurrent() !== true
  ) {
    throw new Error('Invalid Tavern authorization context');
  }

  const { authorizeHypersnapTavern } =
    await (
      import.meta.env.DEV
        ? import('../tavern/hypersnapAuthorization')
        : Promise.reject(
            new Error('Tavern authorization is experimental')
          )
    );

  request.signal.throwIfAborted();

  if (
    request.isCurrent() !== true ||
    request.sessionExpiresAt <= Date.now()
  ) {
    throw new Error('Tavern authorization context changed');
  }

  let issued:
    import('../tavern/authorization').TavernAuthorization
    | undefined;

  try {
    const authorization = await withRestrictedWallet(
      'personal_sign',
      request.signal,
      onUri,
      async (wallet, approvalSignal) => {
        const result = await authorizeHypersnapTavern(
          wallet,
          { ...request, approvalSignal }
        );

        issued = result;

        if (approvalSignal.aborted) {
          result.dispose();
          approvalSignal.throwIfAborted();
        }

        return result;
      }
    );

    request.signal.throwIfAborted();

    if (
      request.isCurrent() !== true ||
      !authorization.isActive()
    ) {
      authorization.dispose();
      throw new Error('Tavern authorization context changed');
    }

    return authorization;
  } catch (error) {
    issued?.dispose();
    throw error;
  }
}

export async function authorizeWorldWithWalletConnect(
  request: Parameters<
    typeof import('../world/hypersnapAuthorization')
      .authorizeHypersnapWorld
  >[1],
  onUri: (uri: string) => void
) {
  request.signal.throwIfAborted();

  if (
    request.publicDisclosureAccepted !== true ||
    request.identity.network !== 'hypersnap' ||
    request.sessionExpiresAt <= Date.now() ||
    request.isCurrent() !== true
  ) {
    throw new Error('Invalid World authorization context');
  }

  const { authorizeHypersnapWorld } =
    await (
      import.meta.env.DEV
        ? import('../world/hypersnapAuthorization')
        : Promise.reject(
            new Error('World authorization is experimental')
          )
    );

  request.signal.throwIfAborted();

  if (
    request.isCurrent() !== true ||
    request.sessionExpiresAt <= Date.now()
  ) {
    throw new Error('World authorization context changed');
  }

  let issued:
    import('../world/authorization').WorldAuthorization
    | undefined;

  try {
    const authorization = await withRestrictedWallet(
      'personal_sign',
      request.signal,
      onUri,
      async (wallet, approvalSignal) => {
        const result = await authorizeHypersnapWorld(
          wallet,
          { ...request, approvalSignal }
        );

        issued = result;

        if (approvalSignal.aborted) {
          result.dispose();
          approvalSignal.throwIfAborted();
        }

        return result;
      }
    );

    request.signal.throwIfAborted();

    if (
      request.isCurrent() !== true ||
      !authorization.isActive()
    ) {
      authorization.dispose();
      throw new Error('World authorization context changed');
    }

    return authorization;
  } catch (error) {
    issued?.dispose();
    throw error;
  }
}
