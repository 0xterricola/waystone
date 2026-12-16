import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/world/navigation.ts';
      export * from './src/world/destination.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
  logLevel: 'silent'
});

const {
  resolveWorldNavigation,
  createWorldNavigationResolver,
  atlasDestination,
  personalDestination
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

test('Atlas occupancy does not depend on carousel selection',
  async () => {
    for (const selection of [0, 1, 999]) {
      assert.deepEqual(
        await resolveWorldNavigation({
          kind: 'atlas',
          selection
        }),
        {
          kind: 'destination',
          destination: atlasDestination()
        }
      );
    }
  }
);

test('Personal worlds preserve network-scoped identity',
  async () => {
    for (const network of [
      'farcaster',
      'hypersnap'
    ]) {
      assert.deepEqual(
        await resolveWorldNavigation({
          kind: 'personal',
          identity: {
            network,
            fid: '42',
            viewedCast: 'private-local-value'
          }
        }),
        {
          kind: 'destination',
          destination: personalDestination({
            network,
            fid: '42'
          })
        }
      );
    }
  }
);

test('Unsupported destinations require departure',
  async () => {
    for (const kind of [
      'live',
      'tavern',
      'title',
      'unknown'
    ]) {
      assert.deepEqual(
        await resolveWorldNavigation({kind}),
        {kind: 'leave'}
      );
    }
  }
);

test('Utility screens do not advertise new destinations',
  async () => {
    for (const kind of [
      'inventory',
      'exchange',
      'menu'
    ]) {
      assert.deepEqual(
        await resolveWorldNavigation({kind}),
        {kind: 'retain'}
      );
    }
  }
);

test('Malformed cartridge cannot become advertised occupancy',
  async () => {
    const resolver =
      createWorldNavigationResolver();

    assert.deepEqual(
      await resolver.resolve({
        kind: 'cartridge',
        cartridge: {}
      }),
      {kind: 'leave'}
    );
  }
);

test('Invalid personal world fails closed',
  async () => {
    const resolver =
      createWorldNavigationResolver();

    assert.deepEqual(
      await resolver.resolve({
        kind: 'personal',
        identity: {
          network: 'unknown',
          fid: '42'
        }
      }),
      {kind: 'leave'}
    );
  }
);

test('Stale navigation cannot overwrite latest destination',
  async () => {
    const resolver =
      createWorldNavigationResolver();

    const stale = resolver.resolve({
      kind: 'atlas'
    });

    const latest = resolver.resolve({
      kind: 'personal',
      identity: {
        network: 'farcaster',
        fid: '42'
      }
    });

    assert.equal(await stale, null);

    assert.deepEqual(
      await latest,
      {
        kind: 'destination',
        destination: personalDestination({
          network: 'farcaster',
          fid: '42'
        })
      }
    );
  }
);

test('Invalidation discards pending navigation',
  async () => {
    const resolver =
      createWorldNavigationResolver();

    const pending = resolver.resolve({
      kind: 'atlas'
    });

    resolver.invalidate();

    assert.equal(await pending, null);
  }
);

test('Closing resolver permanently disables navigation',
  async () => {
    const resolver =
      createWorldNavigationResolver();

    const pending = resolver.resolve({
      kind: 'atlas'
    });

    resolver.close();

    assert.equal(await pending, null);

    assert.equal(
      await resolver.resolve({
        kind: 'atlas'
      }),
      null
    );
  }
);
