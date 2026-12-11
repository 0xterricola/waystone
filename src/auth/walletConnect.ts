import { WALLETCONNECT_OPTIONS } from './walletConnectConfig';

export async function createWalletConnectProvider() {
  const { UniversalProvider } =
    await import('@walletconnect/universal-provider');

  return UniversalProvider.init({
    projectId: WALLETCONNECT_OPTIONS.projectId,
    metadata: WALLETCONNECT_OPTIONS.metadata
  });
}

import {
  signInHypersnap,
  type HypersnapSession,
  type WalletProvider
} from './hypersnap';

let pairingActive = false;

export async function signInWithWalletConnect(
  audience: string,
  signal: AbortSignal,
  onUri: (uri: string) => void
): Promise<HypersnapSession> {
  signal.throwIfAborted();

  if (pairingActive) {
    throw new Error('Wallet pairing already active');
  }

  pairingActive = true;

  try {
    const provider = await createWalletConnectProvider();

    const loginSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(5 * 60_000)
    ]);

    const displayUri = (uri: unknown) => {
      if (
        !loginSignal.aborted &&
        typeof uri === 'string' &&
        uri.startsWith('wc:') &&
        uri.length <= 4096
      ) {
        onUri(uri);
      }
    };

    const abort = () => {
      provider.abortPairingAttempt();
      if (provider.session) {
        void provider.disconnect().catch(() => {});
      }
    };

    provider.on('display_uri', displayUri);
    loginSignal.addEventListener('abort', abort, {
      once: true
    });

    try {
      loginSignal.throwIfAborted();

      if (provider.session) {
        await provider.disconnect();
      }

      loginSignal.throwIfAborted();

      const session = await provider.connect({
        namespaces: {
          eip155: {
            chains: ['eip155:1'],
            methods: ['personal_sign'],
            events: []
          }
        }
      });

      loginSignal.throwIfAborted();

      if (!session) {
        throw new Error('Wallet pairing failed');
      }

      const namespace = session.namespaces.eip155;

      if (
        !namespace ||
        !namespace.methods.includes('personal_sign') ||
        namespace.methods.some(
          method => method !== 'personal_sign'
        )
      ) {
        throw new Error('Unexpected wallet permissions');
      }

      const account = namespace.accounts.find(
        value => /^eip155:1:0x[0-9a-f]{40}$/i.test(value)
      );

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

          if (
            method !== 'personal_sign' ||
            !params ||
            params.length !== 2 ||
            typeof params[0] !== 'string' ||
            typeof params[1] !== 'string' ||
            params[1].toLowerCase() !==
              address.toLowerCase()
          ) {
            throw new Error('Unsupported wallet request');
          }

          const result = await provider.request({
            method,
            params
          }, 'eip155:1');

          loginSignal.throwIfAborted();

          return result;
        }
      };

      return await signInHypersnap(
        wallet,
        audience,
        loginSignal
      );

    } finally {
      loginSignal.removeEventListener('abort', abort);
      provider.removeListener('display_uri', displayUri);

      if (provider.session) {
        await provider.disconnect().catch(() => {});
      }

      await provider.cleanupPendingPairings({
        deletePairings: true
      }).catch(() => {});
    }

  } finally {
    pairingActive = false;
  }
}
