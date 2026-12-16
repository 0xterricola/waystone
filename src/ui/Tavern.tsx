import {
  isTransportOccupied,
  acquireTransportOwnership,
  releaseTransportOwnership
} from '../network/transportOwnership';

import {
  useLayoutEffect,
  useRef,
  useState
} from 'react';

import type {
  IdentityNetwork,
  PlayerIdentity
} from '../auth/identity';

import type {
  WalletProvider
} from '../auth/hypersnap';

import type {
  TavernAuthorization
} from '../tavern/authorization';

import type {
  authorizeHypersnapTavern
} from '../tavern/hypersnapAuthorization';

import type {
  createTavernPresenceEngine
} from '../tavern/presenceEngine';

import TavernConversation from './TavernConversation';

import TavernPrivateConversation
  from './TavernPrivateConversation';

import {
  TravelerProfileProvider,
  TravelerProfileLabel
} from './TravelerProfile';

import './tavern.css';

type Session = Readonly<{
  identity: PlayerIdentity;
  expiresAt: number;
}>;

type Accounts = Readonly<
  Partial<Record<IdentityNetwork, Session>>
>;

type Request = Parameters<
  typeof authorizeHypersnapTavern
>[1];

type Engine = ReturnType<
  typeof createTavernPresenceEngine
>;

type Snapshot = ReturnType<Engine['getSnapshot']>;

type Stage =
  | 'lobby'
  | 'authorizing'
  | 'connecting'
  | 'active'
  | 'leaving'
  | 'failed';

type ApprovalMethod =
  | 'browser'
  | 'walletconnect'
  | 'farcaster';

interface Props {
  accounts: Accounts;
  onReturn: () => void;

  authorizeWalletConnect: (
    request: Request,
    onUri: (uri: string) => void
  ) => Promise<TavernAuthorization>;
}

interface Visit {
  readonly session: Session;
  readonly privateEnabled: boolean;
  readonly controller: AbortController;
  engine?: Engine;
  closing?: Promise<void>;
}


async function closeVisit(visit: Visit): Promise<void> {
  visit.controller.abort();

  if (!visit.engine) return;

  if (!visit.closing) {
    visit.closing = visit.engine.close().then(() => {
      releaseTransportOwnership(visit);
    });
  }

  await visit.closing;
}

const NETWORKS = ['farcaster', 'hypersnap'] as const;

export default function Tavern({
  accounts,
  onReturn,
  authorizeWalletConnect
}: Props) {
  const [selected, setSelected] =
    useState<IdentityNetwork | null>(null);

  const [stage, setStage] = useState<Stage>('lobby');

  const [enablePrivate, setEnablePrivate] =
    useState(false);

  const [qr, setQr] = useState('');
  const [approvalUrl, setApprovalUrl] = useState('');

  const [snapshot, setSnapshot] =
    useState<Snapshot | null>(null);

  const [error, setError] = useState('');

  const currentAccounts = useRef(accounts);
  const root = useRef<HTMLElement>(null);
  const mounted = useRef(false);
  const visitRef = useRef<Visit | null>(null);
  const returning = useRef(false);

  const session = selected
    ? accounts[selected]
    : undefined;

  function isCurrent(visit: Visit): boolean {
    return (
      mounted.current &&
      visitRef.current === visit &&
      !visit.controller.signal.aborted &&
      currentAccounts.current[
        visit.session.identity.network
      ] === visit.session &&
      visit.session.expiresAt > Date.now()
    );
  }

  useLayoutEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;

      const visit = visitRef.current;

      visitRef.current = null;

      if (visit) {
        void closeVisit(visit).catch(() => {});
      }
    };
  }, []);

  useLayoutEffect(() => {
    const container = root.current;
    if (!container) return;

    const target = stage !== 'lobby'
      ? container.querySelector<HTMLElement>(
          '[data-tavern-back]'
        )
      : selected
        ? container.querySelector<HTMLElement>(
            '[data-tavern-focus="primary"]'
          )
        : container.querySelector<HTMLElement>(
            '.tavern-identities button:not(:disabled)'
          ) ?? container.querySelector<HTMLElement>(
            '[data-tavern-back]'
          );

    target?.focus({ preventScroll: true });
  }, [stage, selected]);

  useLayoutEffect(() => {
    currentAccounts.current = accounts;

    const visit = visitRef.current;

    if (visit && !isCurrent(visit)) {
      setQr('');
      setApprovalUrl('');
      setSnapshot(null);
      setError('The selected identity is no longer active.');
      setStage('failed');

      void closeVisit(visit).catch(() => {});
    }
  }, [accounts]);

  function requireCurrent(visit: Visit): void {
    if (!isCurrent(visit)) {
      throw new Error('Tavern visit cancelled');
    }
  }

  async function showQr(
    visit: Visit,
    value: string
  ): Promise<void> {
    requireCurrent(visit);

    const qrcode = await import('qrcode');

    requireCurrent(visit);

    const image = await qrcode.default.toDataURL(value, {
      width: 240,
      margin: 2,
      errorCorrectionLevel: 'M'
    });

    requireCurrent(visit);

    setQr(image);
  }

  async function begin(method: ApprovalMethod) {
    if (!import.meta.env.DEV) {
      setError(
        'Tavern multiplayer is not publicly available yet.'
      );
      return;
    }

    if (
      stage !== 'lobby' ||
      visitRef.current ||
      !session ||
      session.expiresAt <= Date.now()
    ) return;

    if (
      (method === 'farcaster') !==
      (session.identity.network === 'farcaster')
    ) return;

    if (isTransportOccupied()) {
      setError(
        'Previous multiplayer connection is still closing. ' +
        'Return to the Atlas and try again.'
      );
      return;
    }

    const visit: Visit = {
      session,
      privateEnabled:
        import.meta.env.DEV &&
        enablePrivate,
      controller: new AbortController()
    };

    visitRef.current = visit;

    setError('');
    setStage('authorizing');

    const request: Request = {
      identity: session.identity,
      sessionExpiresAt: session.expiresAt,
      publicDisclosureAccepted: true,
      signal: visit.controller.signal,
      isCurrent: () => isCurrent(visit)
    };

    let authorization: TavernAuthorization | undefined;

    try {
      if (method === 'farcaster') {
        const {
          beginFarcasterTavernAuthorization
        } = await import(
          '../tavern/farcasterAuthorization'
        );

        requireCurrent(visit);

        const attempt =
          await beginFarcasterTavernAuthorization(
            request
          );

        try {
          requireCurrent(visit);

          setApprovalUrl(attempt.url);
          await showQr(visit, attempt.url);

          while (!authorization) {
            requireCurrent(visit);

            authorization =
              await attempt.poll() ?? undefined;

            if (!authorization) {
              await new Promise(resolve =>
                setTimeout(resolve, 1000)
              );
            }
          }
        } finally {
          attempt.close();
        }
      } else if (method === 'walletconnect') {
        authorization = await authorizeWalletConnect(
          request,
          uri => {
            if (
              !isCurrent(visit) ||
              !uri.startsWith('wc:') ||
              uri.length > 4096
            ) return;

            void showQr(visit, uri).catch(() => {
              if (isCurrent(visit)) {
                setError('Could not display wallet QR.');
                setStage('failed');

                void closeVisit(visit).catch(() => {});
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

        if (
          !provider ||
          typeof provider.request !== 'function'
        ) {
          throw new Error('No browser wallet');
        }

        const {
          authorizeHypersnapTavern
        } = await import(
          '../tavern/hypersnapAuthorization'
        );

        requireCurrent(visit);

        authorization = await authorizeHypersnapTavern(
          provider,
          request
        );
      }

      requireCurrent(visit);

      setQr('');
      setApprovalUrl('');
      setStage('connecting');

      const [engineModule, backendModule] =
        await Promise.all([
          import('../tavern/presenceEngine'),
          import('../tavern/wakuBackend')
        ]);

      requireCurrent(visit);

      if (isTransportOccupied()) {
        throw new Error('Tavern transport occupied');
      }

      let backend = backendModule.createWakuBackend();

      if (import.meta.env.DEV) {
        const { resolveLogosExperiment } = await import(
          '../tavern/logosExperiment'
        );

        const experiment = resolveLogosExperiment(
          true,
          import.meta.env.VITE_TAVERN_LOGOS_ENDPOINT
        );

        if (experiment) {
          const { createLogosBackend } = await import(
            '../tavern/logosBackend'
          );

          backend = createLogosBackend(experiment);
        }
      }

      requireCurrent(visit);

      if (isTransportOccupied()) {
        throw new Error('Tavern transport occupied');
      }

      const engine =
        engineModule.createTavernPresenceEngine({
          authorization,
          enablePrivate: visit.privateEnabled,
          backend,
          signal: visit.controller.signal,
          isCurrent: () => isCurrent(visit),

          onChange() {
            if (!isCurrent(visit)) return;

            const next = visit.engine?.getSnapshot();

            if (!next) return;

            setSnapshot(next);

            if (next.phase === 'active') {
              setStage('active');
            } else if (next.phase === 'failed') {
              setStage('failed');
              setError('Tavern connection ended.');

              void closeVisit(visit).catch(() => {});
            }
          }
        });

      visit.engine = engine;
      acquireTransportOwnership(visit, 'tavern');

      await engine.start();

      requireCurrent(visit);

      setSnapshot(engine.getSnapshot());
      setStage('active');
    } catch {
      authorization?.dispose();

      if (isCurrent(visit)) {
        setQr('');
        setApprovalUrl('');
        setSnapshot(null);

        // Do not render raw provider errors, which may
        // contain approval URLs or signed material.
        setError(
          'Could not enter the Tavern. ' +
          'Check your identity, wallet and connection.'
        );

        setStage('failed');
      }

      void closeVisit(visit).catch(() => {});
    }
  }

  async function sendConversation(text: string) {
    const visit = visitRef.current;

    if (
      !visit?.engine ||
      stage !== 'active'
    ) {
      throw new Error('Tavern conversation unavailable');
    }

    requireCurrent(visit);

    const result =
      await visit.engine.sendConversation(text);

    requireCurrent(visit);

    return result;
  }

  async function sendPrivateConversation(
    recipient: Parameters<
      Engine['sendPrivateConversation']
    >[0],
    text: string
  ) {
    const visit = visitRef.current;

    if (
      !visit?.engine ||
      !visit.privateEnabled ||
      stage !== 'active'
    ) {
      throw new Error('Private conversation unavailable');
    }

    requireCurrent(visit);

    const result =
      await visit.engine.sendPrivateConversation(
        recipient,
        text
      );

    requireCurrent(visit);

    return result;
  }

  function returnNow() {
    const visit = visitRef.current;

    visitRef.current = null;

    if (visit) {
      void closeVisit(visit).catch(() => {});
    }

    onReturn();
  }

  async function back() {
    if (returning.current) {
      returnNow();
      return;
    }

    const visit = visitRef.current;

    if (
      !visit?.engine ||
      visit.engine.getPhase() !== 'active' ||
      !isCurrent(visit)
    ) {
      returnNow();
      return;
    }

    returning.current = true;

    setStage('leaving');

    try {
      await visit.engine.leave();
    } catch {
      // Departure is best effort. Remote expiry
      // remains authoritative if delivery fails.
    } finally {
      if (
        mounted.current &&
        visitRef.current === visit
      ) {
        returnNow();
      }
    }
  }

  return (
    <section
      ref={root}
      className="tavern-screen"
      aria-label="The Tavern"
    >
      <header className="tavern-heading">
        <span>THE ATLAS / SOCIAL</span>
        <h2>The Tavern</h2>
        <small>Meet fellow travelers.</small>
      </header>

      {stage === 'lobby' && (
        <>
          <p>
            You are invisible until you authorize
            and enter the Tavern.
          </p>

          {!import.meta.env.DEV && (
            <div className="tavern-connection">
              <strong>Multiplayer coming soon</strong>

              <p>
                The Tavern is being prepared for
                decentralized multiplayer.
              </p>

              <small>
                Public network connectivity and
                security validation are pending.
                No authorization or presence
                transmission is enabled.
              </small>
            </div>
          )}

          <h3>Choose your identity</h3>

          <div className="tavern-identities">
            {NETWORKS.map(network => {
              const account = accounts[network];

              const available = Boolean(
                import.meta.env.DEV &&
                account &&
                account.expiresAt > Date.now()
              );

              return (
                <button
                  key={network}
                  disabled={!available}
                  aria-pressed={selected === network}
                  onClick={() => {
                    setError('');
                    setSelected(network);
                  }}
                >
                  <strong>
                    {network === 'farcaster'
                      ? 'Farcaster'
                      : 'Hypersnap'}
                  </strong>

                  <small>
                    {available
                      ? `FID ${account?.identity.fid}`
                      : 'Not connected'}
                  </small>
                </button>
              );
            })}
          </div>

          {!NETWORKS.some(network =>
            accounts[network] &&
            accounts[network]!.expiresAt > Date.now()
          ) && (
            <p>
              Connect an identity in Player Profile
              before entering.
            </p>
          )}

          {import.meta.env.DEV && session && (
            <div className="tavern-consent">
              <h3>Public presence and conversation</h3>

              <p>
                Your selected account, session key,
                signed authorization and wallet
                information will be shared on a
                public peer-to-peer network.
              </p>

              <p>
                Other participants and network observers
                may retain this information.
                Leaving cannot erase their copies.
              </p>

              <p>
                Conversation messages are public,
                authenticated and not encrypted.
                Other participants and observers
                may retain them.
              </p>

              <p>
                No transactions, token transfers or
                social-feed publishing permissions.
              </p>

              {import.meta.env.DEV && (
                <label className="tavern-private-optin">
                  <input
                    type="checkbox"
                    checked={enablePrivate}
                    onChange={event =>
                      setEnablePrivate(
                        event.currentTarget.checked
                      )
                    }
                  />

                  <span>
                    Enable experimental private conversations.
                    Your session encryption public key will
                    be announced to other travelers.
                  </span>
                </label>
              )}

              {selected === 'farcaster' ? (
                <button
                  data-tavern-focus="primary"
                  onClick={() => void begin('farcaster')}
                >
                  Authorize and enter via QR
                </button>
              ) : (
                <>
                  <button
                    data-tavern-focus="primary"
                    onClick={() => void begin('walletconnect')}
                  >
                    Authorize and enter via WalletConnect
                  </button>

                  <button
                    onClick={() => void begin('browser')}
                  >
                    Authorize and enter via browser wallet
                  </button>
                </>
              )}
            </div>
          )}
        </>
      )}

      {stage === 'authorizing' && (
        <div className="tavern-approval">
          <h3>Awaiting approval</h3>

          <p>Approve the dedicated Tavern authorization.</p>

          {qr && (
            <img
              src={qr}
              alt="Tavern authorization QR code"
              width="240"
              height="240"
            />
          )}

          {approvalUrl && (
            <a
              href={approvalUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open Farcaster approval
            </a>
          )}
        </div>
      )}

      {stage === 'connecting' && (
        <p role="status">
          Connecting to Waku…
        </p>
      )}

      {stage === 'active' && (
        <TravelerProfileProvider>
          <div className="tavern-connection">
            <strong>Connected to Tavern</strong>

            <small>
              {snapshot?.delivery === 'accepted'
                ? 'Presence accepted by transport'
                : 'Presence delivery unconfirmed'}
            </small>

            <small>
              {selected} · FID {session?.identity.fid}
            </small>
          </div>

          <h3>
            Travelers · {snapshot?.players.length ?? 0}
          </h3>

          {snapshot?.players.length ? (
            <ul className="tavern-roster">
              {snapshot.players.map(player => (
                <li key={player.identity}>
                  <TravelerProfileLabel
                    network={player.network}
                    fid={player.fid}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p>No other travelers discovered yet.</p>
          )}

          <small>
            Participants are discovered through live
            authenticated presence messages.
          </small>

          {snapshot?.phase === 'active' && (
            <>
              <TavernConversation
                snapshot={snapshot}
                send={sendConversation}
              />

              {import.meta.env.DEV &&
                visitRef.current?.privateEnabled && (
                  <TavernPrivateConversation
                    snapshot={snapshot}
                    send={sendPrivateConversation}
                  />
                )}
            </>
          )}
        </TravelerProfileProvider>
      )}

      {stage === 'leaving' && (
        <p role="status">
          Sending departure…
        </p>
      )}

      {error && (
        <p className="tavern-error" role="alert">
          {error}
        </p>
      )}

      <button
        data-tavern-back
        onClick={() => void back()}
      >
        {stage === 'active'
          ? 'Leave Tavern'
          : stage === 'leaving'
          ? 'Return now'
          : stage === 'authorizing' ||
            stage === 'connecting'
          ? 'Cancel and return'
          : 'Return to Atlas'}
      </button>

      <small className="tavern-controls">
        D-pad Navigate / Cross Select / Circle Back
      </small>
    </section>
  );
}
