import {
  TravelerProfileLabel
} from './TravelerProfile';

import {
  useRef,
  useState
} from 'react';

import type {
  FormEvent
} from 'react';

import type {
  createTavernPresenceEngine
} from '../tavern/presenceEngine';

import {
  validateConversationText
} from '../tavern/conversationStatement';

import {
  MAX_CONVERSATION_TEXT_BYTES
} from '../tavern/protocol';

type Engine = ReturnType<
  typeof createTavernPresenceEngine
>;

type Snapshot = ReturnType<Engine['getSnapshot']>;

interface Props {
  snapshot: Snapshot;
  send: Engine['sendConversation'];
}

export default function TavernConversation({
  snapshot,
  send
}: Props) {
  const [draft, setDraft] = useState('');
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState('');

  const inFlight = useRef(false);

  const bytes = new TextEncoder()
    .encode(draft).byteLength;

  let valid = false;

  try {
    validateConversationText(draft);
    valid = true;
  } catch {
    // Invalid drafts cannot reach authorization.
  }

  async function submit(event: FormEvent) {
    event.preventDefault();

    if (
      inFlight.current ||
      snapshot.sending ||
      snapshot.phase !== 'active' ||
      !valid
    ) return;

    inFlight.current = true;
    setPending(true);
    setStatus('');

    const text = draft;

    // Consume this submission once. Do not restore
    // or automatically retry an uncertain message.
    setDraft('');

    try {
      const result = await send(text);

      setStatus(
        result === 'accepted'
          ? 'Accepted by transport. Recipient delivery unconfirmed.'
          : 'Delivery unknown. Message was not retried.'
      );
    } catch {
      setStatus(
        'Message could not be confirmed. No automatic retry.'
      );
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return (
    <section
      className="tavern-conversation"
      aria-label="Public Tavern conversation"
    >
      <header>
        <h3>Conversation</h3>
        <small>Public · Not encrypted</small>
      </header>

      <div
        className="tavern-message-history"
        role="log"
        aria-label="Tavern messages"
        aria-live="polite"
        aria-relevant="additions"
        tabIndex={0}
      >
        {snapshot.messages.length === 0 ? (
          <p>No messages received yet.</p>
        ) : (
          <ol>
            {snapshot.messages.map(message => (
              <li key={message.id}>
                <TravelerProfileLabel
                  network={message.network}
                  fid={message.fid}
                />

                <p dir="auto">
                  {message.text}
                </p>
              </li>
            ))}
          </ol>
        )}
      </div>

      <form onSubmit={event => void submit(event)}>
        <label htmlFor="tavern-message-draft">
          Say something to the Tavern
        </label>

        <textarea
          id="tavern-message-draft"
          rows={2}
          value={draft}
          maxLength={MAX_CONVERSATION_TEXT_BYTES}
          disabled={pending}
          placeholder="Message fellow travelers…"
          autoComplete="off"
          spellCheck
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
            disabled={
              pending ||
              snapshot.sending ||
              !valid ||
              snapshot.phase !== 'active'
            }
          >
            {pending ? 'Sending…' : 'Send'}
          </button>
        </div>

        {status && (
          <small role="status">{status}</small>
        )}
      </form>
    </section>
  );
}
