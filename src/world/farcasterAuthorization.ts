import type { AppClient } from '@farcaster/auth-client';

import {
  createSessionKey,
  identityId,
  type PlayerIdentity
} from '../auth/identity';

import {
  validateFarcasterSignInUrl
} from '../auth/farcaster';

import {
  createFarcasterWorldNonce,
  createFarcasterWorldVerifier
} from './farcasterCredential';

import {
  encodeWorldCredential,
  verifyWorldCredential,
  MAX_CREDENTIAL_AGE
} from './credential';

import {
  createWorldAuthorization,
  type WorldAuthorization
} from './authorization';

import { WORLD_AUDIENCE } from './protocol';

type AuthorizationClient = Pick<
  AppClient,
  'createChannel' | 'status' | 'verifySignInMessage'
>;

import {
  createWorldDestinationPolicy
} from './destination';

export interface AuthorizationRequest {
  readonly identity: PlayerIdentity;
  readonly sessionExpiresAt: number;
  readonly publicDisclosureAccepted: boolean;
  readonly isCurrent: () => boolean;
  readonly signal: AbortSignal;
}

async function loadAuthorizationClient():
  Promise<AuthorizationClient> {
  const { createAppClient, viemConnector } =
    await import('@farcaster/auth-client');

  return createAppClient({
    ethereum: viemConnector({
      rpcUrl: 'https://mainnet.optimism.io'
    })
  });
}

export async function beginFarcasterWorldAuthorization(
  request: AuthorizationRequest,
  loadClient: () => Promise<AuthorizationClient> =
    loadAuthorizationClient,
  clock: () => number = Date.now
) {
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

  if (identity.network !== 'farcaster') {
    throw new Error('Invalid World authorization network');
  }

  const controller = new AbortController();

  const signal = AbortSignal.any([
    controller.signal,
    authorizationSignal,
    AbortSignal.timeout(5 * 60_000)
  ]);

  const startedAt = clock();

  const deadline = Math.min(
    startedAt + 5 * 60_000,
    sessionExpiresAt
  );

  function requireCurrent(): number {
    signal.throwIfAborted();

    const now = clock();

    if (
      !Number.isSafeInteger(now) ||
      now <= 0 ||
      !Number.isSafeInteger(sessionExpiresAt) ||
      !Number.isSafeInteger(deadline) ||
      now >= deadline ||
      isCurrent() !== true
    ) {
      throw new Error(
        'World authorization context expired or changed'
      );
    }

    return now;
  }

  requireCurrent();

  const client = await loadClient();

  requireCurrent();

  let key: Awaited<ReturnType<
    typeof createSessionKey
  >> | null = await createSessionKey();

  const nonce = await createFarcasterWorldNonce(
    key.publicKey,
    key.challenge
  );

  const requestedAt = requireCurrent();

  const requestedExpiration = Math.min(
    requestedAt + MAX_CREDENTIAL_AGE,
    sessionExpiresAt
  );

  const channel = await client.createChannel({
    domain: new URL(WORLD_AUDIENCE).host,
    siweUri: WORLD_AUDIENCE,
    nonce,
    expirationTime:
      new Date(requestedExpiration).toISOString(),
    acceptAuthAddress: true
  });

  requireCurrent();

  if (
    channel.isError ||
    !channel.response.ok ||
    channel.data.nonce !== nonce ||
    typeof channel.data.channelToken !== 'string' ||
    typeof channel.data.url !== 'string'
  ) {
    throw new Error('Invalid World authorization channel');
  }

  const channelToken = channel.data.channelToken;

  const url = validateFarcasterSignInUrl(
    channel.data.url,
    channelToken
  );

  let polling = false;
  let finished = false;

  function close(): void {
    finished = true;
    key = null;
    controller.abort();
  }

  async function poll():
    Promise<WorldAuthorization | null> {
    if (finished || polling) {
      throw new Error('World authorization unavailable');
    }

    const signingKey = key;

    if (!signingKey) {
      throw new Error('World authorization unavailable');
    }

    polling = true;

    try {
      requireCurrent();

      const status = await client.status({
        channelToken
      });

      requireCurrent();

      if (status.isError || !status.response.ok) {
        throw new Error('World authorization status failed');
      }

      if (status.data.state === 'pending') {
        return null;
      }

      if (
        status.data.state !== 'completed' ||
        status.data.nonce !== nonce ||
        typeof status.data.message !== 'string' ||
        status.data.message.length > 8192 ||
        typeof status.data.signature !== 'string'
      ) {
        throw new Error('Invalid World authorization completion');
      }

      // Parsing supplies candidate timestamps only.
      // The SDK independently verifies the signed message.
      const { parseSiweMessage } =
        await import('viem/siwe');

      requireCurrent();

      const parsed = parseSiweMessage(
        status.data.message
      );

      const issuedAt = parsed.issuedAt?.getTime();
      const expiresAt = parsed.expirationTime?.getTime();

      if (
        issuedAt === undefined ||
        expiresAt === undefined ||
        !Number.isSafeInteger(issuedAt) ||
        !Number.isSafeInteger(expiresAt) ||
        issuedAt < Math.floor(requestedAt / 1000) * 1000 ||
        expiresAt > requestedExpiration
      ) {
        throw new Error('Invalid World authorization lifetime');
      }

      const bytes = encodeWorldCredential({
        network: 'farcaster',
        fid: identity.fid,
        publicKey: signingKey.publicKey,
        joinId: signingKey.challenge,
        issuedAt,
        expiresAt,
        proof: status.data.message,
        signature: status.data.signature.toLowerCase()
      }, requireCurrent());

      const credential = await verifyWorldCredential(
        bytes,
        createFarcasterWorldVerifier(
          async () => client,
          clock
        ),
        signal,
        clock
      );

      requireCurrent();

      const policy = await createWorldDestinationPolicy();

      requireCurrent();

      const authorization = await createWorldAuthorization(
        credential,
        signingKey.privateKey,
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

        // The QR attempt no longer owns the signing key.
        close();

        return authorization;
      } catch (error) {
        authorization.dispose();
        throw error;
      }
    } catch (error) {
      close();
      throw error;
    } finally {
      polling = false;
    }
  }

  return Object.freeze({
    url,
    deadline,
    poll,
    close
  });
}
