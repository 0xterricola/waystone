import {
  useLayoutEffect,
  useRef,
  useState
} from 'react';

import type {
  IdentityNetwork
} from '../auth/identity';

import type {
  IdentitySession
} from '../auth/playerSessions';

import type {
  WalletProvider
} from '../auth/hypersnap';

import type {
  WorldAuthorization
} from '../world/authorization';

import type {
  WorldNavigation
} from '../world/navigation';

import {
  createWorldParticipation,
  type ParticipationRequest
} from '../world/participation';

import {
  createWorldDestinationPolicy
} from '../world/destination';

import {
  createWorldSyncEngine
} from '../world/syncEngine';

import {
  createHypersnapWorldVerifier
} from '../world/hypersnapCredential';

import {
  createFarcasterWorldVerifier
} from '../world/farcasterCredential';

import {
  resolveLogosExperiment
} from '../tavern/logosExperiment';

import {
  isTransportOccupied
} from '../network/transportOwnership';

import {
  TravelerProfileProvider,
  TravelerProfileLabel
} from './TravelerProfile';

import './livingAtlas.css';

type Accounts = Readonly<
  Partial<Record<IdentityNetwork, IdentitySession>>
>;

type Participation = ReturnType<
  typeof createWorldParticipation
>;

type Snapshot = ReturnType<
  Participation['getSnapshot']
>;

type ApprovalMethod =
  | 'browser'
  | 'walletconnect'
  | 'farcaster';

interface Props {
  readonly accounts: Accounts;
  readonly navigation: WorldNavigation;
  readonly canJoin: boolean;
}

const NETWORKS = [
  'farcaster',
  'hypersnap'
] as const;

export default function LivingAtlas({
  accounts,
  navigation,
  canJoin
}: Props) {
  const [expanded, setExpanded] = useState(false);

  const [selected, setSelected] =
    useState<IdentityNetwork | null>(null);

  const [consent, setConsent] = useState(false);

  const [snapshot, setSnapshot] =
    useState<Snapshot>({
      stage: 'offline',
      world: null
    });

  const [qr, setQr] = useState('');
  const [approvalUrl, setApprovalUrl] = useState('');
  const [error, setError] = useState('');

  const mounted = useRef(false);
  const currentAccounts = useRef(accounts);

  const controller =
    useRef<Participation | null>(null);

  const approvalGeneration = useRef(0);
  const qrGeneration = useRef(0);

  const session = selected
    ? accounts[selected]
    : undefined;

  const configured =
    import.meta.env.DEV &&
    !!import.meta.env.VITE_TAVERN_LOGOS_ENDPOINT;

  const stage = snapshot.stage;

  const busy =
    stage === 'authorizing' ||
    stage === 'connecting' ||
    stage === 'leaving';

  const active = stage === 'active';

  function clearApproval(): void {
    qrGeneration.current++;

    setQr('');
    setApprovalUrl('');
  }

  useLayoutEffect(() => {
    mounted.current = true;

    if (!configured) {
      return () => {
        mounted.current = false;
      };
    }

    const next = createWorldParticipation({
      isSessionCurrent(candidate) {
        return (
          mounted.current &&
          currentAccounts.current[
            candidate.identity.network
          ] === candidate &&
          candidate.expiresAt > Date.now()
        );
      },

      async createEngine(
        authorization,
        request,
        onChange
      ) {
        request.signal.throwIfAborted();

        const experiment =
          resolveLogosExperiment(
            import.meta.env.DEV,
            import.meta.env.VITE_TAVERN_LOGOS_ENDPOINT
          );

        if (!experiment) {
          throw new Error(
            'Native multiplayer unavailable'
          );
        }

        const [
          policy,
          { createWorldLogosTransport }
        ] = await Promise.all([
          createWorldDestinationPolicy(),
          import('../world/logosTransport')
        ]);

        request.signal.throwIfAborted();

        if (!request.isCurrent()) {
          throw new Error(
            'World participation cancelled'
          );
        }

        const hypersnap =
          createHypersnapWorldVerifier();

        const farcaster =
          createFarcasterWorldVerifier();

        return createWorldSyncEngine({
          authorization,

          transport:
            createWorldLogosTransport(experiment),

          verifyOwnership: (credential, signal) =>
            credential.network === 'hypersnap'
              ? hypersnap(credential, signal)
              : farcaster(credential, signal),

          signal: request.signal,
          isCurrent: request.isCurrent,
          policy,
          onChange
        });
      },

      onChange() {
        if (
          !mounted.current ||
          controller.current !== next
        ) return;

        const state = next.getSnapshot();

        setSnapshot(state);

        if (state.stage !== 'authorizing') {
          clearApproval();
        }

        if (
          state.stage === 'failed' ||
          state.stage === 'offline'
        ) {
          setConsent(false);
        }

        if (state.stage === 'failed') {
          setError(
            'Multiplayer ended. Return to the Atlas to rejoin.'
          );
        }
      }
    });

    controller.current = next;

    return () => {
      mounted.current = false;
      approvalGeneration.current++;
      qrGeneration.current++;

      controller.current = null;

      void next.dispose().catch(() => {});
    };
  }, [configured]);

  useLayoutEffect(() => {
    currentAccounts.current = accounts;

    void controller.current?.reconcile()
      .catch(() => {});
  }, [accounts]);

  useLayoutEffect(() => {
    void controller.current?.navigate(navigation)
      .catch(() => {});
  }, [navigation]);

  async function showQr(
    request: ParticipationRequest,
    value: string
  ): Promise<void> {
    const generation = ++qrGeneration.current;

    request.signal.throwIfAborted();

    if (!request.isCurrent()) return;

    const qrcode = await import('qrcode');

    const image =
      await qrcode.default.toDataURL(value, {
        width: 240,
        margin: 2,
        errorCorrectionLevel: 'M'
      });

    if (
      mounted.current &&
      generation === qrGeneration.current &&
      !request.signal.aborted &&
      request.isCurrent()
    ) {
      setQr(image);
    }
  }

  async function approve(
    method: ApprovalMethod,
    request: ParticipationRequest
  ): Promise<WorldAuthorization> {
    if (method === 'farcaster') {
      const {
        beginFarcasterWorldAuthorization
      } = await import(
        '../world/farcasterAuthorization'
      );

      request.signal.throwIfAborted();

      const attempt =
        await beginFarcasterWorldAuthorization(
          request
        );

      try {
        request.signal.throwIfAborted();

        if (!request.isCurrent()) {
          throw new Error('Approval cancelled');
        }

        setApprovalUrl(attempt.url);

        await showQr(request, attempt.url);

        while (true) {
          request.signal.throwIfAborted();

          if (!request.isCurrent()) {
            throw new Error('Approval cancelled');
          }

          const authorization =
            await attempt.poll();

          if (authorization) {
            return authorization;
          }

          await new Promise(resolve =>
            setTimeout(resolve, 1000)
          );
        }
      } finally {
        attempt.close();
      }
    }

    if (method === 'walletconnect') {
      const {
        authorizeWorldWithWalletConnect
      } = await import('../auth/walletConnect');

      request.signal.throwIfAborted();

      return authorizeWorldWithWalletConnect(
        request,
        uri => {
          if (
            !request.isCurrent() ||
            !uri.startsWith('wc:') ||
            uri.length > 4096
          ) return;

          void showQr(request, uri).catch(() => {
            if (request.isCurrent()) {
              void controller.current?.cancel()
                .catch(() => {});
            }
          });
        }
      );
    }

    const provider = (
      window as Window & {
        ethereum?: WalletProvider;
      }
    ).ethereum;

    if (
      !provider ||
      typeof provider.request !== 'function'
    ) {
      throw new Error('Browser wallet unavailable');
    }

    const {
      authorizeHypersnapWorld
    } = await import(
      '../world/hypersnapAuthorization'
    );

    request.signal.throwIfAborted();

    return authorizeHypersnapWorld(
      provider,
      request
    );
  }

  async function begin(
    method: ApprovalMethod
  ): Promise<void> {
    const participation = controller.current;

    if (
      !configured ||
      !participation ||
      !canJoin ||
      navigation.kind !== 'atlas' ||
      !session ||
      !consent ||
      active ||
      busy
    ) return;

    if (
      (method === 'farcaster') !==
      (session.identity.network === 'farcaster')
    ) return;

    if (isTransportOccupied()) {
      setError(
        'Another multiplayer connection is active or still closing.'
      );

      return;
    }

    const generation =
      ++approvalGeneration.current;

    setError('');
    clearApproval();

    try {
      await participation.begin(
        session,
        consent,
        request => approve(method, request)
      );
    } catch {
      if (
        mounted.current &&
        generation === approvalGeneration.current &&
        controller.current === participation
      ) {
        setError(
          'Could not join multiplayer. Check your identity and connection.'
        );

        setConsent(false);
      }
    } finally {
      if (
        mounted.current &&
        generation === approvalGeneration.current
      ) {
        clearApproval();
      }
    }
  }

  async function leave(
    graceful: boolean
  ): Promise<void> {
    approvalGeneration.current++;

    clearApproval();
    setConsent(false);
    setError('');

    try {
      const participation = controller.current;

      if (graceful) {
        await participation?.leave();
      } else {
        await participation?.cancel();
      }
    } catch {
      if (mounted.current) {
        setError(
          'Connection cleanup could not be confirmed. Reload before rejoining.'
        );
      }
    }
  }

  if (!configured) return null;

  if (!canJoin && !active && !busy) {
    return null;
  }

  const travelers =
    snapshot.world?.travelers ?? [];

  const destination =
    snapshot.world?.destination;

  const delivery =
    snapshot.world?.delivery;

  return (
    <section
      className="living-atlas"
      aria-labelledby="living-atlas-heading"
    >
      <div className="living-atlas-heading">
        <h3 id="living-atlas-heading">
          Living Atlas
        </h3>

        <span role="status">
          {active
            ? 'Connected'
            : stage === 'offline'
              ? 'Offline'
              : stage}
        </span>
      </div>

      {!active && !busy && !expanded && (
        <button
          onClick={() => setExpanded(true)}
        >
          Join multiplayer
        </button>
      )}

      {!active && !busy && expanded && canJoin && (
        <>
          <small>
            Experimental native Logos network.
          </small>

          <div className="living-atlas-identities">
            {NETWORKS.map(network => {
              const account = accounts[network];

              return (
                <button
                  key={network}
                  disabled={
                    !account ||
                    account.expiresAt <= Date.now()
                  }
                  aria-pressed={selected === network}
                  onClick={() => {
                    setSelected(network);
                    setConsent(false);
                  }}
                >
                  {network === 'farcaster'
                    ? 'Farcaster'
                    : 'Hypersnap'}

                  {account
                    ? ` · #${account.identity.fid}`
                    : ' · Not connected'}
                </button>
              );
            })}
          </div>

          <label className="living-atlas-consent">
            <input
              type="checkbox"
              checked={consent}
              disabled={!session}
              onChange={event =>
                setConsent(event.currentTarget.checked)
              }
            />

            <span>
              Share my identity, signed authorization
              and entered multiplayer worlds publicly.

              <small>
                Observers may retain this information.
                Leaving does not erase prior observations.
                No posting or transaction permissions
                are granted.
              </small>
            </span>
          </label>

          <div className="living-atlas-actions">
            {selected === 'farcaster' ? (
              <button
                disabled={!session || !consent}
                onClick={() => void begin('farcaster')}
              >
                Approve with Farcaster
              </button>
            ) : (
              <>
                <button
                  disabled={!session || !consent}
                  onClick={() => void begin('browser')}
                >
                  Browser wallet
                </button>

                <button
                  disabled={!session || !consent}
                  onClick={() =>
                    void begin('walletconnect')
                  }
                >
                  WalletConnect
                </button>
              </>
            )}

            <button
              onClick={() => {
                setExpanded(false);
                setConsent(false);
                setError('');
              }}
            >
              Cancel
            </button>
          </div>
        </>
      )}

      {busy && (
        <div className="living-atlas-approval">
          <p>
            {stage === 'authorizing'
              ? 'Approve the dedicated World authorization.'
              : stage === 'connecting'
                ? 'Connecting to Logos…'
                : 'Leaving multiplayer…'}
          </p>

          {qr && (
            <img
              src={qr}
              alt="Account authorization QR code"
              width={240}
              height={240}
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

          <button onClick={() => void leave(false)}>
            Cancel
          </button>
        </div>
      )}

      {active && (
        <>
          <div className="living-atlas-heading">
            <strong>
              {destination?.kind === 'atlas'
                ? 'Atlas travelers'
                : destination?.kind === 'personal'
                  ? 'Personal World travelers'
                  : 'World travelers'}
            </strong>

            <span>
              {travelers.length} here
            </span>
          </div>

          <small>
            Public occupancy · {
              delivery === 'accepted'
                ? 'Last publication accepted'
                : delivery === 'unknown'
                  ? 'Publication unconfirmed'
                  : delivery === 'rejected'
                    ? 'Publication rejected'
                    : 'Awaiting publication'
            }
          </small>

          {travelers.length > 0 ? (
            <TravelerProfileProvider>
              <ul className="living-atlas-roster">
                {travelers.map(traveler => (
                  <li key={JSON.stringify([
                    traveler.network,
                    traveler.fid,
                    traveler.joinId,
                    traveler.credentialDigest
                  ])}>
                    <TravelerProfileLabel
                      network={traveler.network}
                      fid={traveler.fid}
                    />
                  </li>
                ))}
              </ul>
            </TravelerProfileProvider>
          ) : (
            <p>No other authenticated travelers here.</p>
          )}

          <button onClick={() => void leave(true)}>
            Leave multiplayer
          </button>
        </>
      )}

      {error && (
        <p role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
