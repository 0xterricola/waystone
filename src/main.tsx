import {
  StrictMode, useEffect, useState,
  useRef, useLayoutEffect
} from 'react';
import {
  useGamepad, type GamepadAction
} from './input/gamepad';
import { createRoot } from 'react-dom/client';
import {
  useCombinedFirehose,
  useSourceFilter,
  mergeByHash
} from './protocol/sources';
import { useCartridgeHistory } from './cartridges/history';
import { getProfile, type Cast, type Profile } from './protocol/api';
import {
  type Cartridge,
  loadLibrary,
  saveLibrary,
  importCartridge,
  exportCartridge
} from './cartridges/cartridge';
import './styles.css';

type InputAction = 'next' | 'previous' | 'eject';

function Post({ cast }: { cast: Cast }) {
  const [profile, setProfile] = useState<Profile>();

  useEffect(() => {
    let active = true;
    getProfile(cast.network, cast.fid)
      .then(p => {
        if (active) setProfile(p);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [cast.network, cast.fid]);

  return (
    <article className="cast">
      <div className="author">
        @{profile?.username ?? cast.fid}
      </div>
      <div className="metadata">

        {new Date(cast.ts).toLocaleString()}
      </div>
      <p>{cast.text}</p>
      {cast.embeds.length > 0 && (
        <small>{cast.embeds.length} attachment(s)</small>
      )}
    </article>
  );
}

function Reader({
  cartridge,
  onEject,
  controller
}: {
  cartridge: Cartridge | 'live';
  onEject: () => void;
  controller: {
    current: ((action: InputAction) => void) | null
  };
}) {
  const feed = useCombinedFirehose();
  const source = cartridge === 'live'
    ? 'combined'
    : cartridge.network;

  const history = useCartridgeHistory(cartridge);

  const merged = mergeByHash(
    [...history.casts, ...feed.casts].map(c => ({
      network: c.network,
      casts: [c]
    }))
  );

  const candidates = merged.filter(c =>
    !feed.removed.has(c.hash) &&
    (
      cartridge === 'live' ||
      (
        cartridge.accounts.includes(c.fid) &&
        (!cartridge.hideReplies || !c.parent)
      )
    )
  );

  const { shown } = useSourceFilter(candidates, source);
  const [selectedHash, setSelectedHash] =
    useState<string | null>(null);

  const index = Math.max(
    0,
    shown.findIndex(c => c.hash === selectedHash)
  );

  const cast = shown[index];

  useEffect(() => {
    if (cast && selectedHash !== cast.hash) {
      setSelectedHash(cast.hash);
    }
  }, [cast?.hash, selectedHash]);

  function dispatch(action: InputAction) {
    if (action === 'eject') {
      onEject();
      return;
    }

    const offset = action === 'next' ? 1 : -1;
    const target = shown[index + offset];

    if (target) setSelectedHash(target.hash);
  }

  useLayoutEffect(() => {
    controller.current = dispatch;
    return () => { controller.current = null; };
  });

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (
          ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) ||
          target.isContentEditable
        )
      ) return;

      const actions: Record<string, InputAction> = {
        ArrowDown: 'next',
        ArrowRight: 'next',
        ArrowUp: 'previous',
        ArrowLeft: 'previous',
        Escape: 'eject'
      };

      const action = actions[event.key];
      if (action) {
        event.preventDefault();
        dispatch(action);
      }
    };

    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shown, index, onEject]);

  return (
    <>
      <div className="hud">
        <span>{cartridge === 'live' ? 'LIVE FEED' : cartridge.name}</span>
        <span>{history.loading
          ? 'LOADING HISTORY'
          : feed.status.toUpperCase()}</span>
        <span>{cast ? index + 1 : 0}/{shown.length}</span>
      </div>

      {cast ? (
        <Post key={cast.hash} cast={cast} />
      ) : (
        <div className="empty">
          {history.loading
            ? 'Loading cartridge history…'
            : history.failures > 0
              ? 'History unavailable. Waiting for live casts…'
              : feed.status === 'error'
                ? 'Network unavailable'
                : 'Waiting for matching casts…'}
        </div>
      )}

      <div className="controls">
        <button
          disabled={index === 0}
          onClick={() => dispatch('previous')}
        >← Previous</button>

        <button onClick={() => dispatch('eject')}>
          ⏏ Eject
        </button>

        <button
          disabled={index + 1 >= shown.length}
          onClick={() => dispatch('next')}
        >Next →</button>
      </div>
    </>
  );
}

function App() {
  const [library, setLibrary] = useState(loadLibrary);
  const [active, setActive] =
    useState<Cartridge | 'live' | null>(null);
  const [input, setInput] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState(0);
  const controller = useRef<
    ((action: InputAction) => void) | null
  >(null);

  function handleGamepad(action: GamepadAction) {
    if (active) {
      if (action === 'back') {
        setActive(null);
      } else if (
        action === 'next' || action === 'previous'
      ) {
        controller.current?.(action);
      }
      return;
    }

    if (busy) return;

    if (action === 'next') {
      setSelection(i => Math.min(library.length, i + 1));
    } else if (action === 'previous') {
      setSelection(i => Math.max(0, i - 1));
    } else if (action === 'select') {
      setActive(
        selection === 0
          ? 'live'
          : library[selection - 1] ?? null
      );
    }
  }

  const connected = useGamepad(handleGamepad, !active);

  useEffect(() => {
    if (connected && !active) {
      document.querySelector('.cartridge.is-selected')
        ?.scrollIntoView({ block: 'nearest' });
    }
  }, [selection, connected, active]);

  async function add() {
    setBusy(true);
    setError('');

    try {
      const cartridge = await importCartridge(input);
      const next = [...library, cartridge];

      saveLibrary(next);
      setLibrary(next);
      setInput('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="console">
      <header>
        <h1>🐈‍⬛ WAYSTONE</h1>
        <span className="controller-status">
          {connected ? '● CONTROLLER' : '○ KEYBOARD'} · V0.2
        </span>
      </header>

      {active ? (
        <Reader
          cartridge={active}
          onEject={() => setActive(null)}
          controller={controller}
        />
      ) : (
        <section className="library">
          <h2>CHOOSE YOUR PATH</h2>

          <button
            className={
              'cartridge' + (selection === 0 ? ' is-selected' : '')
            }
            onFocus={() => setSelection(0)}
            onClick={() => {
              setSelection(0);
              setActive('live');
            }}
          >
            <strong>◈ Live Feed</strong>
            <small>Explore the social web</small>
          </button>

          {library.map((c, i) => (
            <div className="slot" key={i}>
              <button
                className={
                  'cartridge' +
                  (selection === i + 1 ? ' is-selected' : '')
                }
                onFocus={() => setSelection(i + 1)}
                onClick={() => {
                  setSelection(i + 1);
                  setActive(c);
                }}
              >
                <strong>▣ {c.name}</strong>
                <small>{c.accounts.length} accounts</small>
              </button>
              <button onClick={() => exportCartridge(c)}>
                Export
              </button>
            </div>
          ))}

          <textarea
            value={input}
            onChange={e => setInput(e.target.value)}
            placeholder="Paste a cartridge link or JSON"
          />

          <button disabled={busy || !input.trim()} onClick={add}>
            {busy ? 'Importing…' : '+ Import cartridge'}
          </button>

          {error && <p role="alert">{error}</p>}
        </section>
      )}

      {connected && (
        <div className="gamepad-hints">
          {active
            ? 'D-PAD / L1 / R1 Navigate · ○ Return'
            : 'D-PAD Navigate · ✕ Select'}
        </div>
      )}

      <footer>
        Find your people. Choose your path.
      </footer>
    </main>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode><App /></StrictMode>
);
