import { WALLETCONNECT_OPTIONS } from './walletConnectConfig';

export async function createWalletConnectProvider() {
  const { UniversalProvider } =
    await import('@walletconnect/universal-provider');

  return UniversalProvider.init({
    projectId: WALLETCONNECT_OPTIONS.projectId,
    metadata: WALLETCONNECT_OPTIONS.metadata
  });
}
