import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/world/destination.ts';
      export * from './src/cartridges/cartridge.ts';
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
  atlasDestination,
  personalDestination,
  encodeDestination,
  decodeDestination,
  publicCartridgeDestination,
  createWorldDestinationPolicy,
  sameDestination,
  getExchangeCatalog
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

test('Atlas has a stable canonical destination', () => {
  const destination = atlasDestination();

  assert.equal(
    encodeDestination(destination),
    '["atlas"]'
  );

  assert.deepEqual(
    decodeDestination('["atlas"]'),
    destination
  );

  assert.equal(
    Object.isFrozen(destination),
    true
  );
});

test('Personal destinations distinguish identity networks', () => {
  const a = personalDestination({
    network: 'farcaster',
    fid: '21024'
  });

  const b = personalDestination({
    network: 'hypersnap',
    fid: '21024'
  });

  assert.equal(
    sameDestination(a, b),
    false
  );

  assert.deepEqual(
    decodeDestination(encodeDestination(a)),
    a
  );
});

test('Invalid personal identities are rejected', () => {
  for (const fid of [
    '0',
    '-1',
    '001',
    '1.5',
    '18446744073709551616',
    'abc'
  ]) {
    assert.throws(() =>
      personalDestination({
        network: 'hypersnap',
        fid
      })
    );
  }
});

test('World destinations require canonical encoding', () => {
  for (const value of [
    '',
    ' ["atlas"]',
    '["atlas"] ',
    '["atlas",1]',
    '["unknown"]',
    '["personal","foreign","42"]',
    '["personal","farcaster",42]',
    '["cartridge","invalid"]',
    '{"kind":"atlas"}',
    'x'.repeat(129)
  ]) {
    assert.throws(() =>
      decodeDestination(value)
    );
  }
});

test('Public cartridges derive stable content identities', async () => {
  const catalog = getExchangeCatalog();

  assert.ok(catalog.length > 0);

  for (const cartridge of catalog) {
    const original =
      await publicCartridgeDestination(
        cartridge
      );

    const reordered =
      await publicCartridgeDestination({
        ...cartridge,
        name: 'Different local name',
        accounts: [
          ...cartridge.accounts
        ].reverse()
      });

    assert.ok(original);

    assert.match(
      original.digest,
      /^[0-9a-f]{64}$/
    );

    assert.deepEqual(
      original,
      reordered
    );

    assert.deepEqual(
      decodeDestination(
        encodeDestination(original)
      ),
      original
    );
  }
});

test('Custom account lists are not eligible for disclosure', async () => {
  const cartridge = getExchangeCatalog()[0];

  const destination =
    await publicCartridgeDestination({
      ...cartridge,
      accounts: [Number.MAX_SAFE_INTEGER]
    });

  assert.equal(destination, null);
});

test('Changing cartridge network or reply policy changes eligibility', async () => {
  const catalog = getExchangeCatalog();

  const original = catalog[0];

  const destination =
    await publicCartridgeDestination(
      original
    );

  for (const changed of [
    {
      ...original,
      network:
        original.network === 'farcaster'
          ? 'hypersnap'
          : 'farcaster'
    },
    {
      ...original,
      hideReplies: !original.hideReplies
    }
  ]) {
    const candidate =
      await publicCartridgeDestination(
        changed
      );

    if (candidate) {
      assert.notEqual(
        candidate.digest,
        destination.digest
      );
    }
  }
});

test('Destination policy rejects unknown cartridge digests', async () => {
  const policy =
    await createWorldDestinationPolicy();

  const unknown = decodeDestination(
    JSON.stringify([
      'cartridge',
      '0'.repeat(64)
    ])
  );

  assert.equal(
    policy.allows(unknown),
    false
  );

  assert.equal(
    policy.allows(atlasDestination()),
    true
  );

  for (const cartridge of getExchangeCatalog()) {
    assert.equal(
      policy.allows(
        await publicCartridgeDestination(
          cartridge
        )
      ),
      true
    );
  }
});

test('Destination serialization excludes local metadata', async () => {
  const cartridge = getExchangeCatalog()[0];

  const destination =
    await publicCartridgeDestination({
      ...cartridge,
      name: 'Private local label',
      description: 'Private local description'
    });

  const encoded =
    encodeDestination(destination);

  assert.equal(
    encoded.includes('Private'),
    false
  );

  assert.equal(
    JSON.parse(encoded).length,
    2
  );
});
