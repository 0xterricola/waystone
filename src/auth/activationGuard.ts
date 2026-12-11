type Network = 'farcaster' | 'hypersnap';

export interface ActivationAttempt {
  readonly network: Network;
}

interface ActivatableSession {
  identity: { network: Network };
  expiresAt: number;
}

export class ActivationGuard {
  private active: ActivationAttempt | null = null;

  begin(network: Network): ActivationAttempt {
    const attempt = Object.freeze({ network });
    this.active = attempt;
    return attempt;
  }

  cancel(): void {
    this.active = null;
  }

  consume(
    attempt: ActivationAttempt | null,
    session: ActivatableSession,
    now = Date.now()
  ): boolean {
    if (
      !attempt ||
      this.active !== attempt ||
      session.identity.network !== attempt.network ||
      !Number.isFinite(session.expiresAt) ||
      session.expiresAt <= now
    ) {
      return false;
    }

    this.active = null;
    return true;
  }
}
