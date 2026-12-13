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

const {
  createReplyDraft,
  createOriginalCastDraft,
  inspectReplyText,
  canSubmitReply,
  moveReplySelection
} = await import(compile(
  '../src/ui/replyComposer.ts',
  {
    '../protocol/replyMessage':
      compile('../src/protocol/replyMessage.ts')
  }
));

const parent = {
  fid: '4167',
  hash: '0x' + 'ab'.repeat(20),
  text: 'Parent cast'
};

const authorization = Object.freeze({});

const draft = {
  ...createReplyDraft(parent, '21024', authorization),
  text: 'Hello 👋'
};

const active = {
  authorization,
  actor: '21024',
  phase: 'active',
  connected: true,
  busy: null,
  paused: false
};

test('opening composer creates empty parent-bound draft', () => {
  const result = createReplyDraft(parent, '21024', authorization);

  assert.equal(result.text, '');
  assert.equal(result.actor, '21024');
  assert.equal(result.parent.fid, parent.fid);
  assert.equal(result.parent.hash, parent.hash);
  assert.equal(result.parentText, parent.text);
  assert.equal(Object.isFrozen(result.parent), true);
});

test('parent snapshot survives external mutation', () => {
  const original = { ...parent };
  const result = createReplyDraft(original, '21024', authorization);

  original.fid = '1';
  original.text = 'Changed';

  assert.equal(result.parent.fid, '4167');
  assert.equal(result.parentText, 'Parent cast');
});

test('reply counter measures UTF-8 bytes', () => {
  const result = inspectReplyText('🐈'.repeat(80));

  assert.equal(result.bytes, 320);
  assert.equal(result.remaining, 0);
  assert.equal(result.valid, true);
});

test('oversized draft cannot submit', () => {
  const result = inspectReplyText('🐈'.repeat(81));

  assert.equal(result.bytes, 324);
  assert.equal(result.remaining, -4);
  assert.equal(result.valid, false);

  assert.equal(canSubmitReply({
    ...draft,
    text: '🐈'.repeat(81)
  }, active), false);
});

test('empty and whitespace-only drafts cannot submit', () => {
  for (const text of ['', ' ', '\n\t']) {
    assert.equal(
      canSubmitReply({ ...draft, text }, active),
      false
    );
  }
});

test('malformed Unicode cannot submit', () => {
  assert.equal(
    canSubmitReply({ ...draft, text: '\ud800' }, active),
    false
  );
});

test('valid draft permits submission', () => {
  assert.equal(canSubmitReply(draft, active), true);
});

test('actor substitution disables submission', () => {
  assert.equal(canSubmitReply(draft, {
    ...active,
    actor: '1'
  }), false);
});

test('inactive publishing disables submission', () => {
  for (const phase of [
    'disabled', 'authorizing', 'registering',
    'uncertain', 'revoking', 'closed'
  ]) {
    assert.equal(canSubmitReply(draft, {
      ...active, phase
    }), false);
  }
});

test('busy disconnected and paused states disable submission', () => {
  for (const changes of [
    { busy: 'reaction' },
    { busy: 'reply' },
    { busy: 'revoke' },
    { connected: false },
    { paused: true }
  ]) {
    assert.equal(canSubmitReply(draft, {
      ...active, ...changes
    }), false);
  }
});

test('controller selection starts on edit and stays bounded', () => {
  assert.equal(moveReplySelection(0, 'previous'), 0);
  assert.equal(moveReplySelection(0, 'next'), 1);
  assert.equal(moveReplySelection(1, 'next'), 2);
  assert.equal(moveReplySelection(2, 'next'), 2);
  assert.equal(moveReplySelection(2, 'previous'), 1);
});


test('original draft has no reply parent', () => {
  const draft = createOriginalCastDraft('21024', authorization);

  assert.equal(draft.kind, 'original');
  assert.equal(draft.actor, '21024');
  assert.equal(draft.text, '');
  assert.equal(draft.authorization, authorization);
  assert.equal('parent' in draft, false);
});

test('original cast shares composition validation', () => {
  const draft = createOriginalCastDraft('21024', authorization);

  assert.equal(canSubmitReply(draft, active), false);
  assert.equal(canSubmitReply({
    ...draft, text: 'Hello world'
  }, active), true);
  assert.equal(canSubmitReply({
    ...draft, text: '🐈'.repeat(81)
  }, active), false);
});

test('replacement authorization cannot submit an old reply draft', () => {
  assert.equal(canSubmitReply(draft, {
    ...active, authorization: Object.freeze({})
  }), false);

  assert.equal(canSubmitReply(draft, {
    ...active, authorization: null
  }), false);

  assert.equal(draft.text, 'Hello 👋');
});

test('replacement authorization cannot submit an old original draft', () => {
  const original = {
    ...createOriginalCastDraft('21024', authorization),
    text: 'Retained draft'
  };

  assert.equal(canSubmitReply(original, {
    ...active, authorization: Object.freeze({})
  }), false);

  assert.equal(original.text, 'Retained draft');
});

test('reply retains its explicit composition kind', () => {
  assert.equal(draft.kind, 'reply');
  assert.equal(draft.authorization, authorization);
});
