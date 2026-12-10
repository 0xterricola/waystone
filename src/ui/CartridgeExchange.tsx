import {
  cartridgeCurator,
  type Cartridge
} from '../cartridges/cartridge';
import { CartridgeArt } from './CartridgeArt';

export function CartridgeExchange({
  catalog,
  index,
  installed,
  onPrevious,
  onNext,
  onInstall,
  onReturn,
  error
}: {
  catalog: Cartridge[];
  index: number;
  installed: boolean;
  onPrevious: () => void;
  onNext: () => void;
  onInstall: () => void;
  onReturn: () => void;
  error: string;
}) {
  const cartridge = catalog[index];

  return (
    <section className="library exchange">
      <div className="atlas-heading">
        <h2>CARTRIDGE EXCHANGE</h2>
        <button onClick={onReturn}>Back</button>
      </div>

      <div className="atlas-position">
        <span>COMMUNITY WORLDS</span>
        <span>{index + 1} / {catalog.length}</span>
      </div>

      {cartridge ? (
        <div className="atlas-carousel">
          <button
            className="atlas-arrow"
            aria-label="Previous community cartridge"
            disabled={index === 0}
            onClick={onPrevious}
          >‹</button>

          <button
            className="atlas-cartridge exchange-cartridge"
            onClick={onInstall}
          >
            <CartridgeArt
              identity={JSON.stringify([
                cartridge.name,
                cartridge.network,
                cartridge.accounts,
                cartridge.id
              ])}
            />

            <strong>{cartridge.name}</strong>

            <small>
              {cartridge.accounts.length} inhabitants
            </small>

            <div className="cartridge-metadata">
              {cartridgeCurator(cartridge) && (
                <small>
                  By {cartridgeCurator(cartridge)}
                </small>
              )}

              <small>Publisher unverified</small>

              {cartridge.description && (
                <span className="cartridge-description">
                  {cartridge.description}
                </span>
              )}
            </div>

            <span className="exchange-status">
              {installed ? 'INSTALLED' : 'AVAILABLE'}
            </span>

            <span className="atlas-enter">
              {installed ? 'Enter world' : 'Install cartridge'}
            </span>
          </button>

          <button
            className="atlas-arrow"
            aria-label="Next community cartridge"
            disabled={index >= catalog.length - 1}
            onClick={onNext}
          >›</button>
        </div>
      ) : (
        <div className="empty">
          No community cartridges available.
        </div>
      )}

      <small className="exchange-note">
        Community-curated worlds. Free to explore.
      </small>

      {error && <p role="alert">{error}</p>}
    </section>
  );
}
