import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

function productionBoundary(): Plugin {
  return {
    name: 'waystone-production-boundary',
    apply: 'build',

    generateBundle(_options, bundle) {
      const modules = new Set<string>();

      const forbidden = [
        /\/src\/world\//,
        /\/src\/ui\/LivingAtlas\.tsx$/,
        /\/src\/ui\/livingAtlas\.css$/,
        /\/src\/tavern\/logosBackend\.ts$/,
        /\/src\/tavern\/wakuBackend\.ts$/,
        /\/src\/tavern\/presenceEngine\.ts$/,
        /\/src\/tavern\/hypersnapAuthorization\.ts$/,
        /\/src\/tavern\/farcasterAuthorization\.ts$/,
        /\/node_modules\/@waku\//,
        /\/node_modules\/@chainsafe\/libp2p-yamux\//
      ];

      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue;

        for (const id of Object.keys(output.modules)) {
          const normalized = id.replace(/\\/g, '/');

          modules.add(normalized);

          if (
            forbidden.some(pattern =>
              pattern.test(normalized)
            )
          ) {
            this.error(
              `Experimental module in production: ${normalized}`
            );
          }
        }

        const markers = [
          'waystone:world:credential',
          'waystone:world:location',
          'waystone:world:location-frame',
          '/waystone/1/world/json',
          '/waystone/1/tavern/json',
          'waystone:tavern:credential',
          '[Tavern] SDK loading',
          '[Tavern] LightPush submission',
          'Authorize public multiplayer world occupancy.',
          'living-atlas-heading'
        ];

        for (const marker of markers) {
          if (output.code.includes(marker)) {
            this.error(
              `Experimental World marker in ${output.fileName}: ${marker}`
            );
          }
        }
      }

      console.log(
        `PASS: audited ${modules.size} production module entries`
      );

      console.log(
        'PASS: experimental World and native Logos modules excluded'
      );
    }
  };
}

export default defineConfig(({ command }) => ({
  plugins: [
    react(),
    productionBoundary()
  ],
  base: command === 'build' ? '/waystone/' : '/'
}));
