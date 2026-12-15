import type {
  IdentityNetwork
} from '../auth/identity';

import type {
  IdentitySession
} from '../auth/playerSessions';

import type {
  PublishingSelectionState
} from '../auth/publishingSelection';

type Selection =
  PublishingSelectionState<IdentitySession>;

// Do not hide remote recovery just because the selected
// network changed or the authenticated session expired.
export function shouldShowHypersnapPublishing(
  selection: Selection,
  phase: string,
  busy: string | null
): boolean {
  return selection.kind === 'ready' ||
    busy !== null ||
    (phase !== 'disabled' && phase !== 'closed');
}

export function PublishingNetworkSelector({
  selection,
  onSelect
}: {
  selection: Selection;
  onSelect: (network: IdentityNetwork) => void;
}) {
  const selected =
    selection.kind === 'unselected'
      ? null
      : selection.network;

  return (
    <section className="player-identity">
      <h3>Publishing Network</h3>

      <div
        role="group"
        aria-label="Publishing network"
      >
        <button
          className="pause-item"
          aria-pressed={selected === 'hypersnap'}
          disabled={selection.kind === 'ready'}
          onClick={() => onSelect('hypersnap')}
        >
          Hypersnap
        </button>

        <button
          className="pause-item"
          aria-pressed={selected === 'farcaster'}
          disabled={selection.kind === 'blocked'}
          onClick={() => onSelect('farcaster')}
        >
          Farcaster (blocked)
        </button>
      </div>

      <p role="status">
        {selection.kind === 'unselected'
          ? 'Select a publishing network.'
          : selection.kind === 'blocked'
            ? 'Farcaster publishing is not yet available.'
            : selection.kind === 'connect'
              ? 'Connect your Hypersnap identity first.'
              : selection.kind === 'reselect'
                ? 'Identity changed. Select Hypersnap again.'
                : `Hypersnap selected · FID ${selection.fid}`}
      </p>

      {selection.kind === 'blocked' && (
        <small>
          Native browser submission and security
          release gates remain unresolved.
        </small>
      )}

      <small>
        Publishing selection is independent of your
        primary identity. Switching away stops local
        publishing but does not revoke remote signers.
      </small>
    </section>
  );
}
