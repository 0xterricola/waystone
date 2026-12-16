import {
  generatePrivateKey,
  privateKeyToAccount
} from 'viem/accounts';

import { hexToString } from 'viem';

export function installFixtureWallet() {
  const wallet = privateKeyToAccount(
    generatePrivateKey()
  );

  const calls: string[] = [];

  Object.assign(window, {
    ethereum: {
      async request({
        method,
        params
      }: {
        method: string;
        params?: string[];
      }) {
        calls.push(method);

        if (
          method === 'eth_requestAccounts' ||
          method === 'eth_accounts'
        ) {
          return [wallet.address];
        }

        if (
          method === 'personal_sign' &&
          params?.length === 2 &&
          params[1].toLowerCase() ===
            wallet.address.toLowerCase()
        ) {
          const message = hexToString(
            params[0] as `0x${string}`
          );

          if (
            !message.includes(
              'Waystone requests World authorization'
            )
          ) {
            throw new Error(
              'Unexpected signing purpose'
            );
          }

          return wallet.signMessage({
            message
          });
        }

        throw new Error(
          'Unexpected fixture wallet operation'
        );
      }
    },

    fixtureWallet: {
      address: wallet.address.toLowerCase(),
      calls
    }
  });
}
