import { useEffect, useState } from 'react';
import {
  getProfile,
  getProfileCard,
  subscribeProfileCardInvalidation,
  type Cast,
  type Profile,
  type ProfileCard
} from '../protocol/api';
import { Portrait } from './Portrait';
import {
  createEngagementRefresh
} from '../protocol/engagementRefresh';

export function CharacterProfile({
  cast,
  onExplore,
  onReturn
}: {
  cast: Cast;
  onExplore: () => void;
  onReturn: () => void;
}) {
  const [profile, setProfile] = useState<Profile>();
  const [card, setCard] = useState<ProfileCard | null>(null);
  const [loading, setLoading] = useState(true);
  const [cardStatus, setCardStatus] = useState<
    'loading' | 'ready' | 'unavailable'
  >('loading');

  const supportsCard =
    cast.network === 'hypersnap' ||
    cast.fid < 2 ** 32;

  useEffect(() => {
    let active = true;

    setProfile(undefined);
    setLoading(true);

    void getProfile(cast.network, cast.fid)
      .then(value => {
        if (active && value?.fid === cast.fid) {
          setProfile(value);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => { active = false; };
  }, [cast.network, cast.fid]);

  useEffect(() => {
    setCard(null);
    setCardStatus('loading');

    if (!supportsCard) {
      setCardStatus('unavailable');
      return;
    }

    const refresh = createEngagementRefresh<ProfileCard>({
      async read(signal) {
        signal.throwIfAborted();

        const value = await getProfileCard(cast.fid);

        signal.throwIfAborted();

        if (!value) {
          throw new Error('Profile statistics unavailable');
        }

        return value;
      },

      onResult(value) {
        setCard(value);
        setCardStatus('ready');
      },

      onError() {
        // Preserve the last successful snapshot.
        setCardStatus('unavailable');
      }
    });

    const unsubscribe =
      subscribeProfileCardInvalidation(
        cast.fid,
        () => refresh.invalidate()
      );

    function visibilityChanged() {
      refresh.setActive(
        document.visibilityState === 'visible'
      );
    }

    document.addEventListener(
      'visibilitychange',
      visibilityChanged
    );

    visibilityChanged();

    return () => {
      unsubscribe();

      document.removeEventListener(
        'visibilitychange',
        visibilityChanged
      );

      refresh.stop();
    };
  }, [cast.network, cast.fid, supportsCard]);

  return (
    <section className="cast character-profile">
      <small className="conversation-label">
        CHARACTER PROFILE
      </small>

      <div className="dialogue-character">
        <Portrait
          identity={`${cast.network}:${cast.fid}`}
          url={profile?.pfp}
        />

        <div className="character-identity">
          <strong className="character-name">
            {profile?.display ??
              profile?.username ??
              `Character ${cast.fid}`}
          </strong>

          <div className="author">
            @{profile?.username ?? cast.fid}
          </div>

          <div className="metadata">
            FID {cast.fid}
          </div>
        </div>
      </div>

      <div className="character-biography">
        {loading
          ? 'Discovering character…'
          : profile?.bio || card?.bio || 'Biography unavailable.'}
      </div>

      <div className="character-stats">
        <div>
          <strong>
            {card?.followers?.toLocaleString() ?? '—'}
          </strong>
          <small>Followers</small>
        </div>

        <div>
          <strong>
            {card?.following?.toLocaleString() ?? '—'}
          </strong>
          <small>Following</small>
        </div>
      </div>

      <small className="metadata" role="status">
        {supportsCard
          ? cardStatus === 'loading'
            ? 'Loading Hypersnap statistics…'
            : cardStatus === 'unavailable'
              ? card
                ? 'Hypersnap statistics · last known values'
                : 'Hypersnap statistics unavailable'
              : 'Hypersnap statistics'
          : 'Statistics unavailable'}
      </small>

      <button
        className="explore-conversation"
        onClick={onExplore}
      >
        ✕ Explore personal world
      </button>

      <button
        className="character-return"
        onClick={onReturn}
      >
        ○ Return
      </button>
    </section>
  );
}
