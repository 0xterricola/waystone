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
  buildHypersnapWorldMessage,
  createHypersnapWorldVerifier
} from './hypersnapCredential';

import {
  encodeWorldCredential,
  verifyWorldCredential,
  MAX_CREDENTIAL_AGE
} from './credential';

type ResolveCustody = (
  address: string,
  signal: AbortSignal
) => Promise<{ fid: string }>;

import {
  createWorldAuthorization,
  type WorldAuthorization
} from './authorization';

export type { WorldAuthorization } from './authorization';

import {
  createWorldDestinationPolicy
} from './destination';

export interface AuthorizationRequest {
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

export async function authorizeHypersnapWorld(
  provider: WalletProvider,
  request: AuthorizationRequest,
  resolveCustody: ResolveCustody =
    resolveHypersnapCustody,
  clock: () => number = Date.now
): Promise<WorldAuthorization> {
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
    throw new Error('Invalid World authorization network');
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
        'World authorization context expired or changed'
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
    throw new Error('Selected World account mismatch');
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

  const message = buildHypersnapWorldMessage(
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
    throw new Error('Invalid World wallet signature');
  }

  const bytes = encodeWorldCredential({
    ...unsigned,
    signature: signature.toLowerCase()
  }, requireCurrent());

  const verified = await verifyWorldCredential(
    bytes,
    createHypersnapWorldVerifier(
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
    throw new Error('World wallet account changed');
  }

  if (verified.expiresAt <= now) {
    throw new Error('World credential expired');
  }

  const policy = await createWorldDestinationPolicy();

  requireCurrent();

  const authorization = await createWorldAuthorization(
    verified,
    key.privateKey,
    bytes,
    {
      signal: authorizationSignal,
      isCurrent,
      clock,
      policy
    }
  );

  try {
    requireCurrent();

    if (!authorization.isActive()) {
      throw new Error('World authorization inactive');
    }

    return authorization;
  } catch (error) {
    authorization.dispose();
    throw error;
  }
}
