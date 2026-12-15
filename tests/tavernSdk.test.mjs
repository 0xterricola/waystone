import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

test('Waku SDK bundles for a static browser client', async () => {
  const result = await build({
    stdin: {
      contents: `
        export { createLightNode } from '@waku/sdk';
      `,
      resolveDir: process.cwd(),
      loader: 'ts'
    },
    bundle: true,
    platform: 'browser',
    target: 'es2022',
    format: 'esm',
    minify: true,
    write: false,
    metafile: true,
    logLevel: 'silent'
  });

  assert.equal(result.errors.length, 0);

  const outputs = Object.values(result.metafile.outputs);

  assert.equal(
    outputs.flatMap(output => output.imports)
      .filter(item => item.external).length,
    0
  );

  assert.ok(
    Object.keys(result.metafile.inputs).some(
      path => path.includes('@libp2p/peer-store/')
    )
  );
});
