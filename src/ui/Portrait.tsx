import { useImageMode } from './imagePrivacy';
import { useState } from 'react';

export function Portrait({
  identity,
  url
}: {
  identity: string;
  url?: string;
}) {
  const [failed, setFailed] = useState<string>();
  const imageMode = useImageMode();

  let safeUrl: string | undefined;

  try {
    if (url) {
      const parsed = new URL(url);

      if (
        parsed.protocol === 'https:' &&
        !parsed.username &&
        !parsed.password
      ) {
        safeUrl = parsed.href;
      }
    }
  } catch {
    // Use the local portrait.
  }

  let seed = 2166136261;

  for (const char of identity) {
    seed = Math.imul(seed ^ char.charCodeAt(0), 16777619);
  }

  return (
    <div className="portrait" aria-hidden="true">
      {imageMode === 'automatic' &&
        safeUrl && failed !== safeUrl ? (
        <img
          src={safeUrl}
          alt=""
          referrerPolicy="no-referrer"
          onError={() => setFailed(safeUrl)}
        />
      ) : (
        <svg viewBox="0 0 24 24" shapeRendering="crispEdges">
          <rect width="24" height="24"
            fill="var(--ws-background)" />

          <path d="M4 24V19H7V16H17V19H20V24Z"
            fill="var(--ws-border)" />

          <path d="M6 5H18V8H20V16H16V19H8V16H4V8H6Z"
            fill="var(--ws-primary)" />

          <path
            d={seed & 1
              ? 'M4 4H20V9H17V7H7V11H4Z'
              : 'M7 3H17V5H20V10H16V7H8V10H4V5H7Z'}
            fill="var(--ws-surface-raised)"
          />

          <rect x="8" y="11" width="2" height="2"
            fill="var(--ws-background)" />
          <rect x="14" y="11" width="2" height="2"
            fill="var(--ws-background)" />

          <rect x="10" y="16" width="4" height="1"
            fill="var(--ws-background)" />

          {seed & 2 ? (
            <path d="M6 10H18V14H14V12H10V14H6Z"
              fill="var(--ws-surface)" />
          ) : null}
        </svg>
      )}
    </div>
  );
}
