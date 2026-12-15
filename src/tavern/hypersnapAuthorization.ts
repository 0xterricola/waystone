import {
  createSessionKey,
  identityId,
  type PlayerIdentity
} from '../auth/identity';

import type {
  WalletProvider
} from '../auth/hypersnap';

import {
  resolveHypersnapCustody
} from '../auth/hypersnapRegistry';

import {
  buildHypersnapTavernMessage,
  createHypersnapTavernVerifier
} from './hypersnapCredential';

import {
  encodeTavernCredential,
  verifyTavernCredential,
  MAX_CREDENTIAL_AGE
} from './credential';

type ResolveCustody = (
  address: string,
  signal: AbortSignal
) => Promise<{ fid: string }>;

import {
  createTavernAuthorization,
  type TavernAuthorization
} from './authorization';

export type { TavernAuthorization } from './authorization';

interface AuthorizationRequest {
  readonly identity: PlayerIdentity;
  readonly sessionExpiresAt: number;
  readonly publicDisclosureAccepted: boolean;
  readonly isCurrent: () => boolean;
  readonly signal: AbortSignal;
  readonly approvalSignal?: AbortSignal;
}

function selectedAddress(accounts: unknown): string {
  if (
    !Array.isArray(accounts) ||
    typeof accounts[0] !== 'string' ||
    !/^0x[0-9a-f]{40}$/i.test(accounts[0]) ||
    /^0x0{40}$/i.test(accounts[0])
  ) {
    throw new Error('Invalid connected wallet');
  }

  return accounts[0].toLowerCase();
}

export async function authorizeHypersnapTavern(
  provider: WalletProvider,
  request: AuthorizationRequest,
  resolveCustody: ResolveCustody =
    resolveHypersnapCustody,
  clock: () => number = Date.now
): Promise<TavernAuthorization> {
  const identity = Object.freeze({
    ...request.identity
  });

  const sessionExpiresAt = request.sessionExpiresAt;
  const isCurrent = request.isCurrent;
  const authorizationSignal = request.signal;

  if (request.publicDisclosureAccepted !== true) {
    throw new Error('Public disclosure consent required');
  }

  identityId(identity);

  if (identity.network !== 'hypersnap') {
    throw new Error('Invalid Tavern authorization network');
  }

  const signal = AbortSignal.any([
    authorizationSignal,
    ...(request.approvalSignal
      ? [request.approvalSignal]
      : []),
    AbortSignal.timeout(5 * 60_000)
  ]);

  function requireCurrent(): number {
    signal.throwIfAborted();

    const now = clock();

    if (
      !Number.isSafeInteger(now) ||
      now <= 0 ||
      !Number.isSafeInteger(sessionExpiresAt) ||
      sessionExpiresAt <= now ||
      isCurrent() !== true
    ) {
      throw new Error(
        'Tavern authorization context expired or changed'
      );
    }

    return now;
  }

  requireCurrent();

  const accounts = await provider.request({
    method: 'eth_requestAccounts'
  });

  requireCurrent();

  const address = selectedAddress(accounts);

  // Validate selected identity before requesting a signature.
  const ownership = await resolveCustody(
    address,
    signal
  );

  requireCurrent();

  if (ownership.fid !== identity.fid) {
    throw new Error('Selected Tavern account mismatch');
  }

  const key = await createSessionKey();

  const { stringToHex } = await import('viem');

  const issuedAt = requireCurrent();

  const expiresAt = Math.min(
    issuedAt + MAX_CREDENTIAL_AGE,
    sessionExpiresAt
  );

  const unsigned = {
    network: 'hypersnap' as const,
    fid: identity.fid,
    publicKey: key.publicKey,
    joinId: key.challenge,
    issuedAt,
    expiresAt,
    proof: address
  };

  const message = buildHypersnapTavernMessage(
    unsigned
  );

  requireCurrent();

  const signature = await provider.request({
    method: 'personal_sign',
    params: [
      stringToHex(message),
      address
    ]
  });

  requireCurrent();

  if (
    typeof signature !== 'string' ||
    !/^0x[0-9a-f]{130}$/i.test(signature)
  ) {
    throw new Error('Invalid Tavern wallet signature');
  }

  const bytes = encodeTavernCredential({
    ...unsigned,
    signature: signature.toLowerCase()
  }, requireCurrent());

  const verified = await verifyTavernCredential(
    bytes,
    createHypersnapTavernVerifier(
      resolveCustody,
      clock
    ),
    signal,
    clock
  );

  requireCurrent();

  // Confirm the wallet is still connected to the
  // same account after asynchronous verification.
  const currentAccounts = await provider.request({
    method: 'eth_accounts'
  });

  const now = requireCurrent();

  if (selectedAddress(currentAccounts) !== address) {
    throw new Error('Tavern wallet account changed');
  }

  if (verified.expiresAt <= now) {
    throw new Error('Tavern credential expired');
  }

  return createTavernAuthorization(
    verified,
    key.privateKey,
    bytes,
    {
      signal: authorizationSignal,
      isCurrent,
      clock
    }
  );
}
