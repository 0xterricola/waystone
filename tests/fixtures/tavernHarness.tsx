import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import Tavern from '../../src/ui/Tavern';
import type { TavernAuthorization } from '../../src/tavern/authorization';

declare global {
  interface Window {
    __tavernHarness: {
      requested: boolean;
      aborted: boolean;
      disposed: number;
      resolve: () => void;
    };
  }
}

window.__tavernHarness = {
  requested: false,
  aborted: false,
  disposed: 0,
  resolve: () => {}
};

const accounts = {
  hypersnap: {
    identity: {
      network: 'hypersnap' as const,
      fid: '21024'
    },
    expiresAt: Date.now() + 600_000
  }
};

function App() {
  const [visible, setVisible] = useState(true);
  const [returned, setReturned] = useState(false);

  function authorize(
    request: Parameters<
      React.ComponentProps<typeof Tavern>['authorizeWalletConnect']
    >[0]
  ): Promise<TavernAuthorization> {
    return new Promise(resolve => {
      const state = window.__tavernHarness;

      state.requested = true;

      request.signal.addEventListener('abort', () => {
        state.aborted = true;
      }, { once: true });

      state.resolve = () => {
        resolve({
          credential: {} as TavernAuthorization['credential'],
          copyCredentialBytes: () => new Uint8Array(),
          signPresence: async () => new Uint8Array(),
          signConversation: async () => new Uint8Array(),
          signPrivateKey: async () => new Uint8Array(),
    signPrivateMessage: async () => new Uint8Array(),
          isActive: () => true,
          dispose: () => {
            state.disposed++;
          }
        });
      };
    });
  }

  return (
    <>
      <button
        id="force-unmount"
        onClick={() => setVisible(false)}
      >
        Force unmount
      </button>

      {visible && (
        <Tavern
          accounts={accounts}
          onReturn={() => {
            setReturned(true);
            setVisible(false);
          }}
          authorizeWalletConnect={authorize}
        />
      )}

      {returned && <p id="returned">Returned to harness</p>}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
