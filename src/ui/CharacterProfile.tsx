import { useEffect, useState } from 'react';
import {
  getProfile,
  getProfileCard,
  type Cast,
  type Profile,
  type ProfileCard
} from '../protocol/api';
import { Portrait } from './Portrait';

export function CharacterProfile({
  cast,
  onReturn
}: {
  cast: Cast;
  onReturn: () => void;
}) {
  const [profile, setProfile] = useState<Profile>();
  const [card, setCard] = useState<ProfileCard | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;

    setProfile(undefined);
    setCard(null);
    setLoading(true);

    const identity = getProfile(cast.network, cast.fid)
      .then(value => {
        if (active && value?.fid === cast.fid) {
          setProfile(value);
        }
      })
      .catch(() => {});

    const details = cast.network === 'hypersnap'
      ? getProfileCard(cast.fid)
          .then(value => {
            if (active) setCard(value);
          })
          .catch(() => {})
      : Promise.resolve();

    void Promise.allSettled([identity, details])
      .then(() => {
        if (active) setLoading(false);
      });

    return () => { active = false; };
  }, [cast.network, cast.fid]);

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
          : card?.bio || 'Biography unavailable.'}
      </div>

      <button
        className="character-return"
        onClick={onReturn}
      >
        ○ Return
      </button>
    </section>
  );
}
