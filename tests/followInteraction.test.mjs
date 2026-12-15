import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const { outputText } = ts.transpileModule(
  readFileSync(
    new URL(
      '../src/ui/followInteraction.ts',
      import.meta.url
    ),
    'utf8'
  ),
  {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext
    }
  }
);

const {
  followInteractionTarget,
  desiredFollowState,
  followInteractionLabel
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const actor = '21024';

const cast = Object.freeze({
  network: 'hypersnap',
  fid: 4167
});

test('Hypersnap author becomes canonical follow target', () => {
  assert.equal(
    followInteractionTarget(cast, actor),
    '4167'
  );
});

test('native Hypersnap FID is preserved', () => {
  assert.equal(
    followInteractionTarget({
      ...cast,
      fid: 4294967354
    }, actor),
    '4294967354'
  );
});

test('Farcaster discovery does not grant Hypersnap follow authority', () => {
  assert.equal(
    followInteractionTarget({
      ...cast,
      network: 'farcaster'
    }, actor),
    null
  );
});

test('own account is not offered a follow action', () => {
  assert.equal(
    followInteractionTarget({
      ...cast,
      fid: 21024
    }, actor),
    null
  );
});

test('missing cast or actor cannot create a follow target', () => {
  assert.equal(followInteractionTarget(null, actor), null);
  assert.equal(followInteractionTarget(undefined, actor), null);
  assert.equal(followInteractionTarget(cast, null), null);
});

test('unsafe or invalid author FIDs fail closed', () => {
  for (const fid of [
    0, -1, 1.5, Infinity, NaN,
    Number.MAX_SAFE_INTEGER + 1,
    '4167', null, undefined
  ]) {
    assert.equal(
      followInteractionTarget({
        ...cast, fid
      }, actor),
      null
    );
  }
});

test('malformed actor identity fails closed', () => {
  for (const value of [
    '', '0', '-1', '021024', '1e3',
    '18446744073709551616',
    21024, undefined
  ]) {
    assert.equal(
      followInteractionTarget(cast, value),
      null
    );
  }
});

test('confirmed absence permits follow', () => {
  assert.equal(
    desiredFollowState('not-following'),
    true
  );

  assert.equal(
    followInteractionLabel('not-following'),
    'Follow character'
  );
});

test('confirmed presence permits unfollow', () => {
  assert.equal(
    desiredFollowState('following'),
    false
  );

  assert.equal(
    followInteractionLabel('following'),
    'Unfollow character'
  );
});

test('unknown relationship states never authorize mutation', () => {
  for (const status of [
    'idle', 'loading', 'unavailable',
    null, undefined, 'invalid'
  ]) {
    assert.equal(desiredFollowState(status), null);
  }
});

test('loading and unavailable relationship labels are explicit', () => {
  assert.equal(
    followInteractionLabel('loading'),
    'Checking relationship…'
  );

  assert.equal(
    followInteractionLabel('unavailable'),
    'Relationship unavailable'
  );
});
