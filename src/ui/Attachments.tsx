import { canLoadImage, useImageMode } from './imagePrivacy';
import { useEffect, useState } from 'react';
import {
  getCast, getProfile,
  type Cast, type CastId, type Profile
} from '../protocol/api';
import { Portrait } from './Portrait';
import { VideoAttachment } from './VideoAttachment';

function safeUrl(value: string): URL | null {
  try {
    const url = new URL(value);

    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password
    ) return null;

    return url;
  } catch {
    return null;
  }
}

function isImage(url: URL): boolean {
  if (
    url.hostname === 'imagedelivery.net' &&
    url.pathname.split('/').filter(Boolean).length === 3
  ) {
    return true;
  }

  return /\.(png|jpe?g|gif|webp|avif)$/i.test(
    url.pathname
  );
}

function UrlAttachment({ value }: { value: string }) {
  const [failed, setFailed] = useState(false);
  const [approvedUrl, setApprovedUrl] = useState<string>();
  const imageMode = useImageMode();
  const url = safeUrl(value);

  useEffect(() => {
    setApprovedUrl(undefined);
  }, [imageMode, value]);

  if (!url) {
    return (
      <div className="attachment-card">
        <small>Unsupported attachment</small>
      </div>
    );
  }

  if (/\.(m3u8|mp4|webm)$/i.test(url.pathname)) {
    return <VideoAttachment key={url.href} url={url.href} />;
  }

  if (
    isImage(url) &&
    !failed &&
    !canLoadImage(imageMode, url.href, approvedUrl)
  ) {
    return (
      <button
        type="button"
        className="attachment-card image-consent"
        onClick={() => setApprovedUrl(url.href)}
      >
        <small>REMOTE IMAGE BLOCKED</small>
        <strong>Load image</strong>
        <span>{url.hostname}</span>
        <small>
          Loading reveals your IP address to the image host.
        </small>
      </button>
    );
  }

  if (isImage(url) && !failed) {
    return (
      <a
        className="attachment-image"
        href={url.href}
        target="_blank"
        rel="noopener noreferrer"
        aria-label="Open attached image"
      >
        <img
          src={url.href}
          alt="Attached image"
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      </a>
    );
  }

  return (
    <a
      className="attachment-card"
      href={url.href}
      target="_blank"
      rel="noopener noreferrer"
    >
      <small>
        {failed ? 'IMAGE UNAVAILABLE' : 'EXTERNAL LINK'}
      </small>
      <strong>{url.hostname}</strong>
      <span>{url.pathname === '/' ? 'Visit site' : url.pathname}</span>
    </a>
  );
}

export function QuotedCast({
  network,
  reference,
  label = 'QUOTED CAST'
}: {
  network: Cast['network'];
  reference: CastId;
  label?: string;
}) {
  const [quoted, setQuoted] = useState<Cast | null>(null);
  const [profile, setProfile] = useState<Profile>();
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;

    setLoading(true);
    setQuoted(null);
    setProfile(undefined);

    async function resolve() {
      try {
        const result = await getCast(network, reference);

        if (!active) return;

        if (
          !result ||
          result.fid !== reference.fid ||
          result.hash.toLowerCase() !== reference.hash.toLowerCase()
        ) return;

        setQuoted(result);

        const author = await getProfile(
          result.network, result.fid
        ).catch(() => undefined);

        if (active) setProfile(author);
      } catch {
        // A failed quote must not interrupt the reader.
      } finally {
        if (active) setLoading(false);
      }
    }

    void resolve();

    return () => { active = false; };
  }, [network, reference.fid, reference.hash]);

  if (!quoted) {
    return (
      <div className="attachment-card">
        <small>{label}</small>
        <span>
          {loading ? 'Loading conversation…' : 'Post unavailable'}
        </span>
      </div>
    );
  }

  return (
    <section className="attachment-card quoted-cast">
      <small>{label}</small>

      <div className="quoted-character">
        <Portrait
          identity={`${quoted.network}:${quoted.fid}`}
          url={profile?.pfp}
        />

        <div className="character-identity">
          {profile?.display && (
            <strong>{profile.display}</strong>
          )}
          <div className="author">
            @{profile?.username ?? quoted.fid}
          </div>
          <div className="metadata">
            {new Date(quoted.ts).toLocaleString()}
          </div>
        </div>
      </div>

      {quoted.text.trim() && (
        <div className="quoted-text">{quoted.text}</div>
      )}

      {quoted.embeds.length > 0 && (
        <div className="quoted-media">
          {quoted.embeds
            .filter(embed => embed.url)
            .slice(0, 4)
            .map((embed, i) => (
              <UrlAttachment
                key={`${i}:${embed.url}`}
                value={embed.url!}
              />
            ))}
        </div>
      )}
    </section>
  );
}

export function Attachments({
  embeds,
  network
}: {
  embeds: Cast['embeds'];
  network: Cast['network'];
}) {
  if (!embeds.length) return null;

  const visible = embeds.slice(0, 8);
  const ordered = [
    ...visible.filter(embed => embed.url),
    ...visible.filter(embed => !embed.url && embed.castId)
  ];

  return (
    <div className="dialogue-attachments">
      {ordered.map((embed, i) => (
        <div key={`${i}:${embed.url ?? embed.castId?.hash}`}>
          {embed.url ? (
            <UrlAttachment value={embed.url} />
          ) : embed.castId ? (
            <QuotedCast
              network={network}
              reference={embed.castId}
            />
          ) : null}
        </div>
      ))}

      {embeds.length > 8 && (
        <small>{embeds.length - 8} additional attachments</small>
      )}
    </div>
  );
}
