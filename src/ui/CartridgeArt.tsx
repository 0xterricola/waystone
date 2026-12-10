function hashIdentity(identity: string): number {
  let hash = 2166136261;

  for (let i = 0; i < identity.length; i++) {
    hash = Math.imul(
      hash ^ identity.charCodeAt(i), 16777619
    );
  }

  return hash >>> 0;
}

export function CartridgeArt({
  identity
}: {
  identity: string;
}) {
  const seed = hashIdentity(identity);
  const biome = seed % 4;
  const moonX = 42 + ((seed >>> 8) % 76);

  return (
    <svg
      className="cartridge-art"
      viewBox="0 0 160 144"
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      <path d="M12 4H148V140H12Z"
        fill="var(--ws-surface-raised)"
        stroke="var(--ws-border)"
        strokeWidth="2" />

      <svg x="24" y="16" width="112" height="88"
        viewBox="0 0 112 88">

        <rect width="112" height="88"
          fill="var(--ws-background)" />

        {Array.from({ length: 9 }, (_, i) => (
          <rect key={i}
            x={4 + ((seed >>> (i % 16)) + i * 23) % 104}
            y={4 + (i * 13) % 30}
            width="2" height="2"
            fill="var(--ws-text-muted)" />
        ))}

        <rect x={moonX - 24} y="10"
          width="12" height="12"
          fill="var(--ws-primary)" />

        {biome === 0 && (
          <>
            <path
              d="M0 72V56H8V48H16V40H24V24H32V16H40V24H48V40H56V48H64V56H72V40H80V32H88V40H96V56H104V64H112V88H0Z"
              fill="var(--ws-border)" />
            <path d="M24 24H32V16H40V24H48V32H40V28H32V32H24Z"
              fill="var(--ws-text)" />
          </>
        )}

        {biome === 1 && (
          <>
            {[12,38,64,90].map((x,i) => (
              <g key={i}
                transform={`translate(${x} ${20 + i % 2 * 12})`}
                fill="var(--ws-border)">
                <path d="M0 0H6V12H12V24H18V38H-12V24H-6V12H0Z" />
                <rect x="0" y="38" width="6" height="24" />
              </g>
            ))}
          </>
        )}

        {biome === 2 && (
          <>
            <path
              d="M8 88V40H16V32H24V40H32V48H40V24H48V16H64V24H72V48H80V40H88V32H96V40H104V88Z"
              fill="var(--ws-border)" />
            {[20,52,84].map(x => (
              <rect key={x} x={x} y="46"
                width="6" height="12"
                fill="var(--ws-primary)" />
            ))}
            <rect x="48" y="70" width="16" height="18"
              fill="var(--ws-background)" />
          </>
        )}

        {biome === 3 && (
          <>
            <path
              d="M0 66H12V58H24V50H36V42H48V50H60V58H72V66H84V54H96V46H108V54H112V88H0Z"
              fill="var(--ws-warning)" opacity=".7" />
            <path d="M14 76V42H20V56H26V48H32V62H20V76Z"
              fill="var(--ws-surface-raised)" />
          </>
        )}

        <path
          d="M0 76H24V72H48V80H72V72H96V76H112V88H0Z"
          fill="var(--ws-surface)" />

        <rect x="54" y="64" width="4" height="12"
          fill="var(--ws-primary)" />
      </svg>

      <rect x="24" y="112" width="112" height="4"
        fill="var(--ws-border)" />

      {Array.from({ length: 9 }, (_, i) => (
        <rect key={i} x={28 + i * 12} y="124"
          width="8" height="16"
          fill="var(--ws-warning)" />
      ))}
    </svg>
  );
}
