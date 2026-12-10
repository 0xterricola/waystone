import { useState } from 'react';
import type { Cast } from '../protocol/api';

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
  return /\.(png|jpe?g|gif|webp|avif)$/i.test(
    url.pathname
  );
}

function UrlAttachment({ value }: { value: string }) {
  const [failed, setFailed] = useState(false);
  const url = safeUrl(value);

  if (!url) {
    return (
      <div className="attachment-card">
        <small>Unsupported attachment</small>
      </div>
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

export function Attachments({
  embeds
}: {
  embeds: Cast['embeds'];
}) {
  if (!embeds.length) return null;

  return (
    <div className="dialogue-attachments">
      {embeds.slice(0, 8).map((embed, i) => (
        <div key={`${i}:${embed.url ?? embed.castId?.hash}`}>
          {embed.url ? (
            <UrlAttachment value={embed.url} />
          ) : embed.castId ? (
            <div className="attachment-card">
              <small>QUOTED POST</small>
              <strong>FID {embed.castId.fid}</strong>
              <span>{embed.castId.hash}</span>
            </div>
          ) : null}
        </div>
      ))}

      {embeds.length > 8 && (
        <small>{embeds.length - 8} additional attachments</small>
      )}
    </div>
  );
}
