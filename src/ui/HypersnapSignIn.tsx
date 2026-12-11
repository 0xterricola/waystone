import { useEffect, useRef, useState } from 'react';

import type {
  HypersnapSession,
  WalletProvider
} from '../auth/hypersnap';

type ConnectionMode = 'browser' | 'walletconnect';

export function HypersnapSignIn({
  audience,
  onComplete
}: {
  audience: string;
  onComplete: (session: HypersnapSession) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [qr, setQr] = useState('');
  const [mode, setMode] =
    useState<ConnectionMode>('walletconnect');

  const pending = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, []);

  async function connect() {
    if (pending.current) return;

    const controller = new AbortController();
    pending.current = controller;

    const signal = controller.signal;

    setBusy(true);
    setError('');
    setQr('');

    try {
      let session: HypersnapSession;

      if (mode === 'walletconnect') {
        const [auth, qrCode] = await Promise.all([
          import('../auth/walletConnect'),
          import('qrcode')
        ]);

        signal.throwIfAborted();

        session = await auth.signInWithWalletConnect(
          audience,
          signal,
          uri => {
            void qrCode.default.toDataURL(uri, {
              width: 240,
              margin: 2,
              errorCorrectionLevel: 'M'
            }).then(image => {
              if (!signal.aborted &&
                  pending.current === controller) {
                setQr(image);
              }
            }).catch(() => {
              if (!signal.aborted) {
                setError('Could not generate pairing QR.');
                controller.abort();
              }
            });
          }
        );

      } else {
        const provider = (
          window as Window & {
            ethereum?: WalletProvider;
          }
        ).ethereum;

        if (!provider ||
            typeof provider.request !== 'function') {
          throw new Error('No browser wallet detected.');
        }

        const { signInHypersnap } =
          await import('../auth/hypersnap');

        signal.throwIfAborted();

        session = await signInHypersnap(
          provider,
          audience,
          signal
        );
      }

      signal.throwIfAborted();

      setQr('');
      onComplete(session);

    } catch (e) {
      if (!signal.aborted) {
        setError(
          e instanceof Error
            ? e.message
            : 'Wallet authentication failed'
        );
      }
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
        setQr('');
      }
    }
  }

  return (
    <section className="player-signin">
      <h2>HYPERSNAP SIGN IN</h2>

      {!busy && (
        <>
          <button onClick={() => setMode(current =>
            current === 'walletconnect'
              ? 'browser'
              : 'walletconnect'
          )}>
            Method: {
              mode === 'walletconnect'
                ? 'Mobile wallet (QR)'
                : 'Browser wallet'
            }
          </button>

          <button
            data-auth-primary
            onClick={() => void connect()}
          >
            Connect wallet
          </button>
        </>
      )}

      {busy && qr && (
        <>
          <p>Scan with your wallet app.</p>
          <img
            className="player-signin-qr"
            src={qr}
            alt="WalletConnect pairing QR code"
          />
        </>
      )}

      {busy && (
        <small role="status">
          {qr
            ? 'Connect and approve in your wallet.'
            : 'Preparing wallet authentication...'}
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
