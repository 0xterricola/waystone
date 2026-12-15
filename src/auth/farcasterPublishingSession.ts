import type { FarcasterSession } from './farcaster';

import type {
  RegistrationSessionPolicy
} from './reactionRegistration';

const MAX_UINT64 = 18446744073709551615n;

export function bindFarcasterPublishingSession(
  currentSession: () => FarcasterSession | undefined,
  expected: FarcasterSession,
  custodyAddress: string
) {
  if (
    !expected ||
    currentSession() !== expected ||
    expected.identity.network !== 'farcaster' ||
    expected.proof.network !== 'farcaster' ||
    expected.proof.version !== 1
  ) {
    throw new Error('Farcaster identity changed or unavailable');
  }

  const fid = expected.identity.fid;

  if (
    typeof fid !== 'string' ||
    !/^[1-9][0-9]{0,19}$/.test(fid) ||
    BigInt(fid) > MAX_UINT64
  ) {
    throw new Error('Invalid Farcaster FID');
  }

  if (
    typeof custodyAddress !== 'string' ||
    !/^0x[0-9a-fA-F]{40}$/.test(custodyAddress) ||
    /^0x0{40}$/i.test(custodyAddress)
  ) {
    throw new Error('Invalid Farcaster custody address');
  }

  // Selecting an address does not prove ownership.
  // The registration engine must independently verify it.
  const custody = custodyAddress.toLowerCase();

  const proof = expected.proof;
  const key = expected.key;

  const snapshot = Object.freeze({
    fid,
    expiresAt: expected.expiresAt,
    publicKey: proof.publicKey,
    challenge: proof.challenge,
    message: proof.message,
    signature: proof.signature
  });

  function assertBound(session: FarcasterSession): void {
    if (
      session !== expected ||
      currentSession() !== expected ||
      session.identity.network !== 'farcaster' ||
      session.identity.fid !== snapshot.fid ||
      session.expiresAt !== snapshot.expiresAt ||
      session.proof !== proof ||
      session.key !== key ||
      proof.network !== 'farcaster' ||
      proof.version !== 1 ||
      proof.publicKey !== snapshot.publicKey ||
      proof.challenge !== snapshot.challenge ||
      proof.message !== snapshot.message ||
      proof.signature !== snapshot.signature ||
      key.publicKey !== snapshot.publicKey ||
      key.challenge !== snapshot.challenge
    ) {
      throw new Error('Farcaster publishing session changed');
    }
  }

  const policy: RegistrationSessionPolicy<FarcasterSession> =
    Object.freeze({
      network: 'farcaster',

      validate(session: FarcasterSession, now: number) {
        assertBound(session);

        if (
          !Number.isSafeInteger(now) ||
          now <= 0 ||
          !Number.isSafeInteger(snapshot.expiresAt) ||
          snapshot.expiresAt <= now
        ) {
          throw new Error('Farcaster publishing session expired');
        }
      },

      custody(session: FarcasterSession) {
        assertBound(session);
        return custody;
      },

      expiresAt(session: FarcasterSession) {
        assertBound(session);
        return snapshot.expiresAt;
      }
    });

  policy.validate(expected, Date.now());

  return Object.freeze({
    currentSession: () =>
      currentSession() === expected ? expected : undefined,
    policy
  });
}
