import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function compile(path, imports = {}) {
  let { outputText } = ts.transpileModule(
    readFileSync(new URL(path, import.meta.url), 'utf8'),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext
      }
    }
  );

  for (const [name, url] of Object.entries(imports)) {
    outputText = outputText.replaceAll(
      "'" + name + "'", JSON.stringify(url)
    ).replaceAll(
      '"' + name + '"', JSON.stringify(url)
    );
  }

  return 'data:text/javascript;base64,' +
    Buffer.from(outputText).toString('base64');
}

const removal = compile('../src/protocol/castRemoval.ts');

const {
  normalizeRemovalHash,
  castRemovalKey,
  isRemovedCast
} = await import(removal);

const {
  createDeletionDraft,
  ownsDeletionTarget,
  canConfirmDeletion,
  moveDeletionSelection
} = await import(compile('../src/ui/deletionDraft.ts', {
  '../protocol/castRemoval': removal
}));

const hash = '0x' + 'ab'.repeat(20);
const base64 = Buffer.from(hash.slice(2), 'hex').toString('base64');
const cast = { fid: 21024, hash, text: 'My cast' };
const authorization = Object.freeze({});

const active = {
  actor: '21024',
  authorization,
  phase: 'active',
  connected: true,
  busy: null,
  paused: false
};

test('hex and canonical base64 identify the same removal', () => {
  assert.equal(normalizeRemovalHash(hash), hash);
  assert.equal(normalizeRemovalHash(base64), hash);
  assert.equal(
    normalizeRemovalHash(hash.toUpperCase()),
    hash
  );
});

test('invalid removal hashes are rejected', () => {
  for (const value of [
    null, 1, '', '0x1234', base64.slice(0, -1),
    'A'.repeat(27) + '!', '0x' + 'ff'.repeat(21)
  ]) {
    assert.equal(normalizeRemovalHash(value), null);
  }
});

test('noncanonical base64 padding bits are rejected', () => {
  const alphabet =
    'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  const last = alphabet.indexOf(base64[26]);
  const noncanonical =
    base64.slice(0, 26) + alphabet[last ^ 1] + '=';

  assert.equal(normalizeRemovalHash(noncanonical), null);
});

test('removal keys preserve exact uint64 owners', () => {
  for (const fid of [
    '21024', '4294967296', '18446744073709551615'
  ]) {
    assert.equal(castRemovalKey(fid, base64), `${fid}:${hash}`);
  }
});

test('invalid removal owners are rejected', () => {
  for (const fid of [
    0, -1, 1.2, Number.MAX_SAFE_INTEGER + 1,
    '', '01', '-1', '18446744073709551616'
  ]) {
    assert.equal(castRemovalKey(fid, hash), null);
  }
});

test('a removal cannot suppress another author with the same hash', () => {
  const removed = new Set([castRemovalKey(cast.fid, hash)]);

  assert.equal(isRemovedCast(removed, cast), true);
  assert.equal(isRemovedCast(removed, {
    ...cast, fid: 4167
  }), false);
});

test('cached casts remain suppressed by confirmed removal records', () => {
  const removed = new Set([
    castRemovalKey(cast.fid, base64)
  ]);

  for (let refresh = 0; refresh < 3; refresh++) {
    const cached = [{ ...cast }, { ...cast, fid: 4167 }];

    assert.deepEqual(
      cached.filter(item => !isRemovedCast(removed, item)),
      [{ ...cast, fid: 4167 }]
    );
  }
});

test('only exact owned targets can open deletion', () => {
  assert.equal(ownsDeletionTarget(cast, '21024'), true);
  assert.equal(ownsDeletionTarget(cast, '4167'), false);
  assert.equal(ownsDeletionTarget(cast, null), false);
  assert.equal(ownsDeletionTarget(null, '21024'), false);
  assert.equal(ownsDeletionTarget({
    ...cast, hash: base64
  }, '21024'), false);
});

test('foreign cast cannot create deletion draft', () => {
  assert.throws(() =>
    createDeletionDraft(cast, '4167', authorization)
  );
});

test('deletion draft snapshots immutable target and text', () => {
  const original = { ...cast };
  const draft = createDeletionDraft(
    original, '21024', authorization
  );

  original.fid = 4167;
  original.hash = '0x' + 'ff'.repeat(20);
  original.text = 'Changed';

  assert.deepEqual(draft.target, { fid: '21024', hash });
  assert.equal(draft.text, cast.text);
  assert.equal(Object.isFrozen(draft), true);
  assert.equal(Object.isFrozen(draft.target), true);
});

test('valid deletion requires matching active authorization', () => {
  const draft = createDeletionDraft(
    cast, '21024', authorization
  );

  assert.equal(canConfirmDeletion(draft, active), true);

  for (const changes of [
    { actor: '4167' },
    { authorization: null },
    { authorization: Object.freeze({}) },
    { phase: 'uncertain' },
    { phase: 'closed' },
    { phase: 'revoking' },
    { connected: false },
    { busy: 'reaction' },
    { paused: true }
  ]) {
    assert.equal(canConfirmDeletion(
      draft, { ...active, ...changes }
    ), false);
  }
});

test('deletion controller selection stays bounded', () => {
  assert.equal(moveDeletionSelection('previous'), 0);
  assert.equal(moveDeletionSelection('next'), 1);
});
