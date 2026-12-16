import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/network/transportOwnership.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  bundle: true,
  format: 'esm',
  write: false
});

let runtime = 0;

async function fixture() {
  return import(
    'data:text/javascript;base64,' +
    Buffer.from(
      compiled.outputFiles[0].text +
      '\n// runtime ' + runtime++
    ).toString('base64')
  );
}

test('Tavern excludes concurrent World ownership', async () => {
  const gate = await fixture();
  const tavern = {};
  const world = {};

  gate.acquireTransportOwnership(tavern, 'tavern');

  assert.equal(gate.isTransportOccupied(), true);

  assert.throws(() =>
    gate.acquireTransportOwnership(world, 'world')
  );

  assert.equal(gate.getTransportPurpose(), 'tavern');
});

test('World excludes concurrent Tavern ownership', async () => {
  const gate = await fixture();

  gate.acquireTransportOwnership({}, 'world');

  assert.throws(() =>
    gate.acquireTransportOwnership({}, 'tavern')
  );

  assert.equal(gate.getTransportPurpose(), 'world');
});

test('Foreign owners cannot release transport ownership', async () => {
  const gate = await fixture();
  const owner = {};

  gate.acquireTransportOwnership(owner, 'world');

  assert.equal(
    gate.releaseTransportOwnership({}),
    false
  );

  assert.equal(gate.isTransportOccupied(), true);
});

test('Confirmed cleanup permits another protocol', async () => {
  const gate = await fixture();
  const owner = {};

  gate.acquireTransportOwnership(owner, 'world');

  assert.equal(
    gate.releaseTransportOwnership(owner),
    true
  );

  assert.equal(gate.isTransportOccupied(), false);

  gate.acquireTransportOwnership({}, 'tavern');

  assert.equal(gate.getTransportPurpose(), 'tavern');
});

test('Stale ownership release cannot unlock replacement', async () => {
  const gate = await fixture();
  const first = {};
  const replacement = {};

  gate.acquireTransportOwnership(first, 'world');
  gate.releaseTransportOwnership(first);

  gate.acquireTransportOwnership(
    replacement,
    'tavern'
  );

  assert.equal(
    gate.releaseTransportOwnership(first),
    false
  );

  assert.equal(gate.getTransportPurpose(), 'tavern');
});
