import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const { outputText } = ts.transpileModule(
  readFileSync(
    new URL('../src/protocol/castEngagement.ts', import.meta.url),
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
  engagementKey,
  parseCastEngagement,
  subscribeEngagementInvalidation,
  invalidateCastEngagement
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const target = {
  fid: 21024,
  hash: '0xe11dfc65b4f6a8965e0233d95f57acec7bebadd1'
};

function fixture() {
  return {
    casts: [{
      object: 'cast',
      hash: target.hash.slice(2),
      author: { fid: target.fid },
      reactions: {
        likes_count: 6,
        recasts_count: 0,
        likes: [],
        recasts: []
      },
      replies: { count: 1 }
    }]
  };
}

test('production-shaped aggregate response', () => {
  assert.deepEqual(
    parseCastEngagement(fixture(), target),
    { likes: 6, recasts: 0, replies: 1 }
  );
});

test('confirmed zero counts remain zero', () => {
  const payload = fixture();
  payload.casts[0].reactions.likes_count = 0;
  payload.casts[0].replies.count = 0;

  assert.deepEqual(
    parseCastEngagement(payload, target),
    { likes: 0, recasts: 0, replies: 0 }
  );
});

test('unknown cast is not represented as zero', () => {
  assert.equal(
    parseCastEngagement({ casts: [] }, target),
    null
  );
});

test('hash normalization accepts prefixed uppercase hash', () => {
  const payload = fixture();
  payload.casts[0].hash = target.hash.toUpperCase();

  assert.equal(
    parseCastEngagement(payload, target).likes,
    6
  );
});

test('canonical string author is accepted', () => {
  const payload = fixture();
  payload.casts[0].author.fid = String(target.fid);

  assert.equal(
    parseCastEngagement(payload, target).likes,
    6
  );
});

test('native Hypersnap author is accepted', () => {
  const payload = fixture();
  payload.casts[0].author.fid = '4294967354';

  assert.equal(parseCastEngagement(payload, {
    ...target, fid: 4294967354
  }).likes, 6);
});

for (const [name, mutate] of [
  ['wrong author', c => { c.author.fid = 4167; }],
  ['wrong hash', c => { c.hash = 'ff'.repeat(20); }],
  ['wrong object', c => { c.object = 'user'; }],
  ['missing likes', c => { delete c.reactions.likes_count; }],
  ['missing recasts', c => { delete c.reactions.recasts_count; }],
  ['missing replies', c => { delete c.replies; }],
  ['negative count', c => { c.replies.count = -1; }],
  ['fractional count', c => { c.replies.count = 1.5; }],
  ['unsafe count', c => {
    c.replies.count = Number.MAX_SAFE_INTEGER + 1;
  }],
  ['numeric string', c => { c.replies.count = '1'; }],
  ['null count', c => { c.replies.count = null; }],
  ['boolean count', c => { c.replies.count = true; }]
]) {
  test(`rejects ${name}`, () => {
    const payload = fixture();
    mutate(payload.casts[0]);

    assert.throws(() =>
      parseCastEngagement(payload, target)
    );
  });
}

test('duplicate response records are rejected', () => {
  const payload = fixture();
  payload.casts.push(payload.casts[0]);

  assert.throws(() =>
    parseCastEngagement(payload, target)
  );
});

test('invalid response envelope is rejected', () => {
  for (const payload of [null, {}, [], { casts: null }]) {
    assert.throws(() =>
      parseCastEngagement(payload, target)
    );
  }
});

test('target key binds author and normalized hash', () => {
  assert.equal(
    engagementKey(target),
    `${target.fid}:${target.hash}`
  );

  assert.notEqual(
    engagementKey({ ...target, fid: 4167 }),
    engagementKey(target)
  );

  assert.throws(() =>
    engagementKey({ ...target, fid: 0 })
  );
});

test('later snapshots replace rather than accumulate counts', () => {
  const before = parseCastEngagement(fixture(), target);

  const payload = fixture();
  payload.casts[0].reactions.likes_count = 5;
  payload.casts[0].replies.count = 0;

  const after = parseCastEngagement(payload, target);

  assert.equal(before.likes, 6);
  assert.equal(after.likes, 5);
  assert.equal(after.replies, 0);
});


test('invalidation normalizes publishing identity and hash', () => {
  let calls = 0;

  const unsubscribe = subscribeEngagementInvalidation(
    target,
    () => calls++
  );

  try {
    invalidateCastEngagement({
      fid: String(target.fid),
      hash: target.hash.toUpperCase()
    });

    assert.equal(calls, 1);
  } finally {
    unsubscribe();
  }
});

test('invalidation isolates author and hash', () => {
  let calls = 0;

  const unsubscribe = subscribeEngagementInvalidation(
    target,
    () => calls++
  );

  try {
    invalidateCastEngagement({
      ...target,
      fid: 4167
    });

    invalidateCastEngagement({
      ...target,
      hash: '0x' + 'ff'.repeat(20)
    });

    invalidateCastEngagement({
      ...target,
      fid: '021024'
    });

    invalidateCastEngagement({
      ...target,
      fid: '9007199254740993'
    });

    assert.equal(calls, 0);
  } finally {
    unsubscribe();
  }
});

test('unsubscription removes only the selected listener', () => {
  let calls = 0;

  const callback = () => calls++;

  const first = subscribeEngagementInvalidation(
    target, callback
  );

  const second = subscribeEngagementInvalidation(
    target, callback
  );

  first();
  first();

  try {
    invalidateCastEngagement(target);
    assert.equal(calls, 1);
  } finally {
    second();
  }

  invalidateCastEngagement(target);
  assert.equal(calls, 1);
});

test('subscriber failure cannot interrupt confirmed publishing', () => {
  let calls = 0;

  const first = subscribeEngagementInvalidation(
    target,
    () => { throw new Error('Subscriber failure'); }
  );

  const second = subscribeEngagementInvalidation(
    target,
    () => calls++
  );

  try {
    assert.doesNotThrow(() =>
      invalidateCastEngagement(target)
    );

    assert.equal(calls, 1);
  } finally {
    first();
    second();
  }
});
