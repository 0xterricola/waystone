export function TitleLandscape() {
  return (
    <svg
      className="title-landscape"
      viewBox="0 0 320 180"
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      <rect width="320" height="180"
        fill="var(--ws-background)" />

      <g className="landscape-stars"
        fill="var(--ws-primary)">
        {[
          [14,12], [42,25], [76,8], [105,32],
          [133,14], [197,9], [245,32],
          [290,17], [307,47], [220,50]
        ].map(([x,y], i) => (
          <rect key={i} x={x} y={y}
            width="2" height="2" opacity=".7" />
        ))}
      </g>

      <path
        d="M246 13H262V17H270V25H274V41H270V49H262V53H246V49H238V41H234V25H238V17H246Z"
        fill="var(--ws-text)" opacity=".8"
      />

      <path
        d="M0 108H16V92H32V76H48V60H64V44H80V60H96V76H112V92H128V104H144V88H160V72H176V56H192V72H208V88H224V76H240V60H256V44H272V60H288V76H304V92H320V180H0Z"
        fill="var(--ws-surface-raised)"
      />

      <path
        d="M0 124H32V116H64V124H96V112H128V120H160V112H192V124H224V116H256V108H288V120H320V180H0Z"
        fill="var(--ws-surface)"
      />

      {[15,48,83,228,262,298].map((x,i) => (
        <g key={i}
          transform={`translate(${x} ${i % 2 === 0 ? 93 : 106})`}
          fill="var(--ws-background)">
          <path d="M0 0H8V12H16V24H24V36H-16V24H-8V12H0Z" />
          <rect x="1" y="36" width="6" height="9" />
        </g>
      ))}

      <path
        d="M0 156H80V148H128V140H192V148H240V156H320V180H0Z"
        fill="var(--ws-surface-raised)"
      />

      <path d="M104 180H216L173 144H147Z"
        fill="var(--ws-border)" opacity=".6" />

      <rect x="134" y="139" width="52" height="6"
        fill="var(--ws-background)" />

      <path d="M144 139V88H150V78H170V88H176V139Z"
        fill="var(--ws-border)" />

      <path d="M144 88H150V78H156V139H144Z"
        fill="var(--ws-surface)" />

      <path className="waystone-rune"
        d="M158 92H162V103H168V110H162V124H158V110H152V103H158Z"
        fill="var(--ws-primary)" />

      <g className="landscape-particles"
        fill="var(--ws-primary)">
        {[
          [133,85], [184,103], [127,119],
          [187,132], [174,68]
        ].map(([x,y],i) => (
          <rect key={i} x={x} y={y}
            width="2" height="2" />
        ))}
      </g>
    </svg>
  );
}
