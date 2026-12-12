import {
  createReactionAuthorization,
  verifyReactionAuthorization,
  type AuthorizationInput
} from './reactionAuthorization';

import { abortable } from './abortable';
import type { WalletProvider } from './hypersnap';

const FARCASTER_EPOCH = 1609459200;

function now(): number {
  return Math.floor(Date.now() / 1000) - FARCASTER_EPOCH;
}

function serializeTypedData(
  payload: ReturnType<
    typeof createReactionAuthorization
  >['request' | 'keyAdd']
): string {
  return JSON.stringify({
    ...payload,
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' }
      ],
      ...payload.types
    }
  }, (_, value) =>
    typeof value === 'bigint'
      ? value.toString()
      : value
  );
}

export async function approveReactionKey(
  provider: WalletProvider,
  input: AuthorizationInput,
  signal: AbortSignal
) {
  signal.throwIfAborted();

  const snapshot = { ...input };
  const authorization = createReactionAuthorization(snapshot);

  const approvalSignal = AbortSignal.any([
    signal,
    AbortSignal.timeout(300_000)
  ]);

  function ensureFresh(): void {
    approvalSignal.throwIfAborted();

    const current = now();

    if (current < snapshot.timestamp ||
        current >= authorization.deadline) {
      throw new Error('Reaction authorization expired');
    }
  }

  async function request(
    method: string,
    params?: unknown[]
  ): Promise<unknown> {
    ensureFresh();

    const result = await abortable(
      provider.request({ method, params }),
      approvalSignal
    );

    ensureFresh();
    return result;
  }

  async function checkAccount(): Promise<void> {
    const accounts = await request('eth_requestAccounts');

    if (!Array.isArray(accounts) ||
        !accounts.length ||
        typeof accounts[0] !== 'string' ||
        accounts[0].toLowerCase() !==
          authorization.custody) {
      throw new Error('Connected wallet custody mismatch');
    }
  }

  await checkAccount();

  async function sign(
    payload: typeof authorization.request |
      typeof authorization.keyAdd
  ): Promise<`0x${string}`> {
    const signature = await request(
      'eth_signTypedData_v4',
      [
        authorization.custody,
        serializeTypedData(payload)
      ]
    );

    if (typeof signature !== 'string' ||
        !/^0x[0-9a-fA-F]{130}$/.test(signature)) {
      throw new Error('Invalid wallet signature');
    }

    return signature as `0x${string}`;
  }

  const requestSignature = await sign(
    authorization.request
  );

  const custodySignature = await sign(
    authorization.keyAdd
  );

  const verified = await verifyReactionAuthorization(
    snapshot,
    requestSignature,
    custodySignature,
    now()
  );

  ensureFresh();

  return verified;
}
