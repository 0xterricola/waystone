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
  const id = (() => {
    try {
      const value = JSON.parse(identity);
      return Array.isArray(value) ? value[3] : null;
    } catch {
      return null;
    }
  })();

  const bounty = id === 'c338b165-e206-4c75-bb18-04900a5027b6';
  const treasury = id === 'e57c6daf-f22e-4e60-8e5e-772cfac5db59';
  const custom = bounty || treasury;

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

        {!custom && biome === 0 && (
          <>
            <path
              d="M0 72V56H8V48H16V40H24V24H32V16H40V24H48V40H56V48H64V56H72V40H80V32H88V40H96V56H104V64H112V88H0Z"
              fill="var(--ws-border)" />
            <path d="M24 24H32V16H40V24H48V32H40V28H32V32H24Z"
              fill="var(--ws-text)" />
          </>
        )}

        {!custom && biome === 1 && (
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

        {!custom && biome === 2 && (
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

        {!custom && biome === 3 && (
          <>
            <path
              d="M0 66H12V58H24V50H36V42H48V50H60V58H72V66H84V54H96V46H108V54H112V88H0Z"
              fill="var(--ws-warning)" opacity=".7" />
            <path d="M14 76V42H20V56H26V48H32V62H20V76Z"
              fill="var(--ws-surface-raised)" />
          </>
        )}

        {bounty && (
          <>
            <rect width="112" height="88" fill="#183A37" />
            <rect y="64" width="112" height="24" fill="#234B3C" />

            {[8, 90].map(x => (
              <path key={x}
                d={`M${x} 72v-44h6v-12h6v12h6v44Z`}
                fill="#386B4B" />
            ))}

            <path d="M24 32H88V40H96V80H16V40H24Z"
              fill="#392524" />
            <rect x="24" y="32" width="64" height="20"
              fill="#B77B32" />
            <rect x="20" y="56" width="72" height="20"
              fill="#865027" />
            <path d="M24 32H32V76H24ZM80 32H88V76H80Z"
              fill="#F7C85B" />
            <rect x="16" y="48" width="80" height="8"
              fill="#E9AA40" />
            <rect x="48" y="48" width="16" height="16"
              fill="#FCE18C" />
            <rect x="54" y="52" width="4" height="8"
              fill="#392524" />
            <path d="M52 8H56V16H64V20H56V28H52V20H44V16H52Z"
              fill="#FFF0B0" />
          </>
        )}

        {treasury && (
          <>
            <rect width="112" height="88" fill="#29233F" />
            <path
              d="M8 24H16V16H32V24H40V16H72V24H80V16H96V24H104V88H8Z"
              fill="#453C60" />
            <rect x="8" y="72" width="96" height="16"
              fill="#191A32" />

            {[[20,52],[36,64],[64,56],[80,68],[52,32]].map(
              ([x,y],i) => (
                <g key={i}
                  transform={`translate(${x} ${y})`}>
                  <path d="M0 0H16V4H20V20H16V24H0V20H-4V4H0Z"
                    fill="#B47B28" />
                  <rect y="4" width="16" height="16"
                    fill="#EDB742" />
                  <rect x="4" y="4" width="4" height="12"
                    fill="#FFE38A" />
                </g>
              )
            )}

            <path d="M80 8H84V16H92V20H84V28H80V20H72V16H80Z"
              fill="#FFF0B0" />
          </>
        )}

        {!custom && (<>\n        <path
          d="M0 76H24V72H48V80H72V72H96V76H112V88H0Z"
          fill="var(--ws-surface)" />

        <rect x="54" y="64" width="4" height="12"
          fill="var(--ws-primary)" />
        </>)}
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
