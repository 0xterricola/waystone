import type { FarcasterSession } from './farcaster';

import {
  createBoundReactionRegistration,
  type RegistrationDependencies
} from './reactionRegistration';

import {
  bindFarcasterPublishingSession
} from './farcasterPublishingSession';

import {
  createFarcasterCustodyVerifier
} from './reactionCustody';

import {
  createFarcasterSignerApi
} from './reactionSignerApi';

import {
  createFarcasterSubmission
} from '../protocol/reactionSubmission';

import {
  createFarcasterStateApi
} from '../protocol/reactionStateApi';

import {
  createReactionReconciliation
} from './reactionReconciliation';

import { createPostingKey } from './postingKey';

export interface FarcasterRegistrationOptions {
  readonly transport: typeof fetch;
  readonly approve: RegistrationDependencies['approve'];
}

// This factory requires an authenticated Farcaster session.
// Custody selection alone does not prove custody ownership.
//
// Explicit dependencies support offline integration testing.
// Do not wire this factory to live publishing before release
// gates in docs/farcaster-publishing-security.md are satisfied.
export function createFarcasterRegistration(
  currentSession: () => FarcasterSession | undefined,
  expected: FarcasterSession,
  custodyAddress: string,
  options: FarcasterRegistrationOptions
) {
  const transport = options?.transport;
  const approve = options?.approve;

  if (
    typeof transport !== 'function' ||
    typeof approve !== 'function'
  ) {
    throw new Error(
      'Explicit Farcaster transport and approval required'
    );
  }

  const binding = bindFarcasterPublishingSession(
    currentSession,
    expected,
    custodyAddress
  );

  const dependencies: RegistrationDependencies =
    Object.freeze({
      createKey: createPostingKey,
      custody: createFarcasterCustodyVerifier(transport),
      signers: createFarcasterSignerApi(transport),
      submission: createFarcasterSubmission(transport),
      approve,
      now: () => Date.now(),
      reactions: createFarcasterStateApi(transport),
      reconciliation: createReactionReconciliation()
    });

  return createBoundReactionRegistration(
    binding.currentSession,
    binding.policy,
    dependencies
  );
}
