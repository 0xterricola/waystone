import { useEffect, useRef, useState } from 'react';

import type {
  HypersnapSession,
  WalletProvider
} from '../auth/hypersnap';

export function HypersnapSignIn({
  audience,
  onComplete
}: {
  audience: string;
  onComplete: (session: HypersnapSession) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const pending = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, []);

  async function connect() {
    if (pending.current) return;

    const provider = (
      window as Window & {
        ethereum?: WalletProvider;
      }
    ).ethereum;

    if (!provider ||
        typeof provider.request !== 'function') {
      setError('No browser wallet detected.');
      return;
    }

    const controller = new AbortController();
    pending.current = controller;

    setBusy(true);
    setError('');

    try {
      const { signInHypersnap } =
        await import('../auth/hypersnap');

      controller.signal.throwIfAborted();

      const session = await signInHypersnap(
        provider,
        audience,
        controller.signal
      );

      controller.signal.throwIfAborted();

      onComplete(session);
    } catch (e) {
      if (!controller.signal.aborted) {
        setError(
          e instanceof Error
            ? e.message
            : 'Wallet authentication failed'
        );
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;

        if (!controller.signal.aborted) {
          setBusy(false);
        }
      }
    }
  }

  return (
    <section className="player-signin">
      <h2>HYPERSNAP SIGN IN</h2>

      <p>
        Connect the wallet that owns your
        Hypersnap account.
      </p>

      <button
        disabled={busy}
        onClick={() => void connect()}
      >
        {busy ? 'Authenticating...' : 'Connect wallet'}
      </button>

      {busy && (
        <small role="status">
          Approve in your wallet.
          Registry verification may take a moment.
        </small>
      )}

      {error && <p role="alert">{error}</p>}

      <small>
        Identity only. No transactions,
        recovery phrases or posting permissions.
      </small>
    </section>
  );
}
