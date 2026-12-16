import {
  useEffect,
  useRef,
  useState,
  type FormEvent
} from 'react';

import {
  TravelerProfileLabel
} from './TravelerProfile';

import type {
  createTavernPresenceEngine
} from '../tavern/presenceEngine';

import {
  validateConversationText
} from '../tavern/conversationStatement';

import {
  MAX_CONVERSATION_TEXT_BYTES
} from '../tavern/protocol';

import {
  sameBinding
} from '../tavern/privateKeys';

import {
  privateSessionId,
  selectPrivatePeer,
  privateThread
} from '../tavern/privateSelection';

type Engine = ReturnType<
  typeof createTavernPresenceEngine
>;

type Snapshot = ReturnType<Engine['getSnapshot']>;

interface Props {
  snapshot: Snapshot;
  send: Engine['sendPrivateConversation'];
}

export default function TavernPrivateConversation({
  snapshot,
  send
}: Props) {
  const [selection, setSelection] = useState('');
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState('');

  const inFlight = useRef(false);

  const peer = selectPrivatePeer(
    snapshot.privatePeers,
    selection
  );

  const unavailable = Boolean(selection && !peer);

  useEffect(() => {
    if (!unavailable) return;

    setSelection('');
    setDraft('');
    setStatus('Recipient session is no longer available.');
  }, [unavailable]);

  const messages = privateThread(
    snapshot.privateMessages,
    snapshot.privateIdentity,
    peer
  );

  const bytes = new TextEncoder()
    .encode(draft).byteLength;

  let valid = false;

  try {
    validateConversationText(draft);
    valid = true;
  } catch {
    // Invalid drafts cannot reach encryption.
  }

  const ready =
    snapshot.phase === 'active' &&
    snapshot.privateReady &&
    peer !== null &&
    !pending &&
    !snapshot.sending;

  async function submit(event: FormEvent) {
    event.preventDefault();

    if (
      inFlight.current ||
      !ready ||
      !valid ||
      !peer
    ) return;

    const recipient = peer;
    const text = draft;

    inFlight.current = true;

    setPending(true);
    setStatus('');
    setDraft('');

    try {
      const outcome = await send(
        recipient,
        text
      );

      setStatus(
        outcome === 'accepted'
          ? 'Accepted by transport. Recipient delivery unconfirmed.'
          : 'Delivery unknown. Message was not retried.'
      );
    } catch {
      setStatus(
        'Private message could not be confirmed. No automatic retry.'
      );
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <section
      className="tavern-conversation tavern-private"
      aria-label="Private Tavern conversation"
    >
      <header>
        <h3>Private conversation</h3>

        <small>
          End-to-end encrypted · Experimental
        </small>

        <small>
          {snapshot.privateReady
            ? 'Your session encryption key is active.'
            : 'Waiting for encryption availability.'}
        </small>
      </header>

      <small>
        Message content is encrypted. Participant identities,
        timing and message sizes remain visible to network
        observers. Recipients may retain messages.
      </small>

      <label htmlFor="tavern-private-recipient">
        Choose a traveler session
      </label>

      <select
        id="tavern-private-recipient"
        value={peer ? selection : ''}
        disabled={pending}
        onChange={event => {
          setSelection(event.currentTarget.value);
          setDraft('');
          setStatus('');
        }}
      >
        <option value="">
          Select recipient…
        </option>

        {snapshot.privatePeers.map(candidate => (
          <option
            key={privateSessionId(candidate)}
            value={privateSessionId(candidate)}
          >
            {candidate.network} · FID {candidate.fid}
            {' · Session '}
            {candidate.joinId.slice(0, 12)}
          </option>
        ))}
      </select>

      {peer ? (
        <div className="tavern-private-peer">
          <TravelerProfileLabel
            network={peer.network}
            fid={peer.fid}
          />

          <small>
            Session {peer.joinId.slice(0, 12)}
          </small>

          <small>
            Authenticated encryption key.
            Recipient availability and delivery are unconfirmed.
          </small>
        </div>
      ) : (
        <small>
          {snapshot.privatePeers.length === 0
            ? 'No eligible private traveler sessions discovered.'
            : 'Choose a session to open a private conversation.'}
        </small>
      )}

      <div
        className="tavern-message-history"
        role="log"
        aria-label="Selected private conversation messages"
        aria-live="polite"
        aria-relevant="additions"
        tabIndex={0}
      >
        {!peer ? (
          <p>No private conversation selected.</p>
        ) : messages.length === 0 ? (
          <p>No private messages yet.</p>
        ) : (
          <ol>
            {messages.map(message => (
              <li key={message.id}>
                {snapshot.privateIdentity &&
                  sameBinding(
                    message.sender,
                    snapshot.privateIdentity
                  ) ? (
                    <small>You · Outgoing</small>
                  ) : (
                    <TravelerProfileLabel
                      network={message.sender.network}
                      fid={message.sender.fid}
                    />
                  )}

                <p dir="auto">
                  {message.text}
                </p>
              </li>
            ))}
          </ol>
        )}
      </div>

      <form onSubmit={event => void submit(event)}>
        <label htmlFor="tavern-private-draft">
          Encrypted message
        </label>

        <textarea
          id="tavern-private-draft"
          rows={2}
          value={draft}
          maxLength={MAX_CONVERSATION_TEXT_BYTES}
          disabled={!ready}
          placeholder="Message selected traveler privately…"
          autoComplete="off"
          autoCorrect="off"
          autoCapitalize="off"
          spellCheck={false}
          onChange={event =>
            setDraft(event.currentTarget.value)
          }
        />

        <div className="tavern-composer-footer">
          <small
            className={
              bytes > MAX_CONVERSATION_TEXT_BYTES
                ? 'tavern-error'
                : undefined
            }
          >
            {bytes}/{MAX_CONVERSATION_TEXT_BYTES} bytes
          </small>

          <button
            type="submit"
            disabled={!ready || !valid}
          >
            {pending
              ? 'Sending…'
              : 'Send encrypted'}
          </button>
        </div>

        {status && (
          <small role="status">{status}</small>
        )}
      </form>

      <small>
        Private history is held in memory for this visit.
        Leaving clears this client's private history.
      </small>
    </section>
  );
}
