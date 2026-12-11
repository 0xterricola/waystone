import { useEffect, useState } from 'react';

import type {
  FarcasterSession
} from '../auth/farcaster';

type Step =
  | { kind: 'starting' }
  | { kind: 'waiting'; qr: string; url: string }
  | { kind: 'verifying' }
  | { kind: 'error'; message: string };

export function FarcasterSignIn({
  audience,
  onComplete
}: {
  audience: string;
  onComplete: (session: FarcasterSession) => void;
}) {
  const [step, setStep] =
    useState<Step>({ kind: 'starting' });

  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;

    let timer: ReturnType<typeof setTimeout>;

    setStep({ kind: 'starting' });

    async function run() {
      try {
        const [
          auth,
          qrCode
        ] = await Promise.all([
          import('../auth/farcaster'),
          import('qrcode')
        ]);

        signal.throwIfAborted();

        const request =
          await auth.beginFarcasterSignIn(audience);

        signal.throwIfAborted();

        const url = new URL(request.url);

        if (
          url.protocol !== 'https:' ||
          url.username ||
          url.password
        ) {
          throw new Error('Invalid sign-in link');
        }

        const qr = await qrCode.default.toDataURL(
          request.url,
          {
            width: 240,
            margin: 2,
            errorCorrectionLevel: 'M'
          }
        );

        signal.throwIfAborted();

        setStep({
          kind: 'waiting',
          qr,
          url: request.url
        });

        async function poll() {
          try {
            signal.throwIfAborted();

            const session =
              await auth.pollFarcasterSignIn(
                request, signal
              );

            signal.throwIfAborted();

            if (session) {
              setStep({ kind: 'verifying' });
              onComplete(session);
              return;
            }

            timer = setTimeout(poll, 2000);
          } catch (e) {
            if (signal.aborted) return;

            setStep({
              kind: 'error',
              message: e instanceof Error
                ? e.message
                : 'Authentication failed'
            });
          }
        }

        timer = setTimeout(poll, 2000);

      } catch (e) {
        if (signal.aborted) return;

        setStep({
          kind: 'error',
          message: e instanceof Error
            ? e.message
            : 'Authentication failed'
        });
      }
    }

    void run();

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [audience, attempt, onComplete]);

  return (
    <section className="player-signin">
      <h2>FARCASTER SIGN IN</h2>

      {step.kind === 'starting' && (
        <p role="status">Preparing sign-in...</p>
      )}

      {step.kind === 'waiting' && (
        <>
          <p>Scan with your phone and approve.</p>

          <img
            className="player-signin-qr"
            src={step.qr}
            alt="Farcaster authentication QR code"
          />

          <a
            href={step.url}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open Farcaster (farcaster.xyz)
          </a>

          <small role="status">
            Waiting for authentication...
          </small>
        </>
      )}

      {step.kind === 'verifying' && (
        <p role="status">Completing sign-in...</p>
      )}

      {step.kind === 'error' && (
        <>
          <p role="alert">{step.message}</p>
          <button onClick={() =>
            setAttempt(i => i + 1)
          }>
            Try again
          </button>
        </>
      )}

      <small>
        Identity only. No posting permissions.
      </small>
    </section>
  );
}
