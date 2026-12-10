function safeLink(value: string): string | null {
  try {
    const url = new URL(value);

    return url.protocol === 'https:' &&
      !url.username &&
      !url.password
      ? url.href
      : null;
  } catch {
    return null;
  }
}

export function DialogueText({ text }: { text: string }) {
  if (!text.trim()) return null;

  const length = Array.from(text).length;

  const density =
    length > 1000 ? 'extended' :
    length > 400 ? 'long' :
    length < 100 ? 'short' :
    'standard';

  const parts = text.split(/(https:\/\/[^\s<>"']+)/g);

  return (
    <div className={`dialogue-text dialogue-${density}`}>
      <p>
        {parts.map((part, i) => {
          if (i % 2 === 0) return part;

          const value = part.replace(/[.,!?;:]+$/, '');
          const suffix = part.slice(value.length);
          const href = safeLink(value);

          if (!href) return part;

          return (
            <span key={i}>
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
              >
                {value}
              </a>
              {suffix}
            </span>
          );
        })}
      </p>
    </div>
  );
}
