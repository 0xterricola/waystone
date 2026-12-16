import {
  createContext,
  useContext,
  useEffect,
  useState
} from 'react';

import type { ReactNode } from 'react';

import {
  identityId,
  type PlayerIdentity
} from '../auth/identity';

import {
  createTravelerProfileCache,
  type TravelerProfile
} from '../tavern/travelerProfile';

import { getTravelerProfile } from '../protocol/api';

type Cache = ReturnType<
  typeof createTravelerProfileCache
>;

interface ProfileContext {
  cache: Cache;
  externalAvatars: boolean;
}

const Context =
  createContext<ProfileContext | null>(null);

export function TravelerProfileProvider({
  children
}: {
  children: ReactNode;
}) {
  const [cache, setCache] =
    useState<Cache | null>(null);

  const [externalAvatars, setExternalAvatars] =
    useState(false);

  useEffect(() => {
    const next = createTravelerProfileCache(
      getTravelerProfile
    );

    setCache(next);

    return () => next.close();
  }, []);

  return (
    <Context.Provider
      value={cache ? {
        cache,
        externalAvatars
      } : null}
    >
      <label className="tavern-avatar-preference">
        <input
          type="checkbox"
          checked={externalAvatars}
          onChange={event =>
            setExternalAvatars(
              event.currentTarget.checked
            )
          }
        />

        <span>
          Load external avatars
          <small>
            Image hosts may receive your IP address.
          </small>
        </span>
      </label>

      {children}
    </Context.Provider>
  );
}

export function TravelerProfileLabel({
  network,
  fid
}: PlayerIdentity) {
  const context = useContext(Context);
  const cache = context?.cache;
  const externalAvatars =
    context?.externalAvatars ?? false;

  const identity = identityId({ network, fid });

  const [profile, setProfile] =
    useState<TravelerProfile | null>(null);

  const [failedAvatar, setFailedAvatar] =
    useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;

    setProfile(null);
    setFailedAvatar(null);

    if (!cache) return;

    async function refresh() {
      try {
        const value = await cache!.read({
          network,
          fid
        });

        if (!active) return;

        if (value?.identity === identity) {
          setProfile(value);
        }

        // Retry saturated or unavailable lookups
        // without reacting to every heartbeat.
        timer = setTimeout(
          () => void refresh(),
          value ? 60_000 : 30_000
        );
      } catch {
        if (!active) return;

        timer = setTimeout(
          () => void refresh(),
          30_000
        );
      }
    }

    void refresh();

    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [cache, network, fid, identity]);

  const current =
    profile?.identity === identity
      ? profile
      : null;

  const name =
    current?.display ??
    current?.username ??
    `Traveler ${fid}`;

  const initials = Array.from(name)
    .slice(0, 2)
    .join('')
    .toUpperCase();

  const avatar = externalAvatars
    ? current?.pfp
    : undefined;

  return (
    <div className="tavern-traveler">
      <span
        className="tavern-traveler-avatar"
        aria-hidden="true"
      >
        {avatar && failedAvatar !== avatar ? (
          <img
            src={avatar}
            alt=""
            width={32}
            height={32}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setFailedAvatar(avatar)}
          />
        ) : (
          <span dir="auto">{initials}</span>
        )}
      </span>

      <div className="tavern-traveler-details">
        <strong dir="auto">{name}</strong>

        {current?.username && (
          <small dir="auto">
            @{current.username}
          </small>
        )}

        <small className="tavern-traveler-binding">
          {network} · FID {fid}
        </small>
      </div>
    </div>
  );
}
