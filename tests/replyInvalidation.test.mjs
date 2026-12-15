import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function moduleUrl(source) {
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext
    }
  });

  return 'data:text/javascript;base64,' +
    Buffer.from(outputText).toString('base64');
}

function source(path) {
  return readFileSync(
    new URL(`../src/${path}`, import.meta.url),
    'utf8'
  );
}

const removalUrl = moduleUrl(
  source('protocol/castRemoval.ts')
);

const apiUrl = moduleUrl(`
  let reader;

  export function setReader(next) {
    reader = next;
  }

  export function getReplies(...args) {
    return reader(...args);
  }
`);

const { setReader } = await import(apiUrl);

const repliesUrl = moduleUrl(
  source('reader/replies.ts')
    .replace("'../protocol/api'", JSON.stringify(apiUrl))
    .replace(
      "'../protocol/castRemoval'",
      JSON.stringify(removalUrl)
    )
);

const {
  cachedReplies,
  discoverReplies,
  reconcileReplyIndex,
  invalidateHypersnapReplies,
  subscribeReplyInvalidation
} = await import(repliesUrl);

const {
  createDeletionDraft
} = await import(moduleUrl(
  source('ui/deletionDraft.ts').replace(
    "'../protocol/castRemoval'",
    JSON.stringify(removalUrl)
  )
));

function cast(fid, network = 'hypersnap') {
  return {
    network,
    fid,
    hash: '0x' + fid.toString(16).padStart(40, '0'),
    ts: fid,
    text: 'test cast',
    mentions: [],
    mentionsPositions: [],
    embeds: []
  };
}

function reply(parent, fid) {
  return {
    ...cast(fid, parent.network),
    parent: {
      fid: parent.fid,
      hash: parent.hash
    }
  };
}

function deferred() {
  let resolve;
  let reject;

  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });

  return { promise, resolve, reject };
}

test('reply discovery deduplicates pending requests and caches results', async () => {
  const parent = cast(101);
  const response = deferred();
  let calls = 0;

  setReader(() => {
    calls++;
    return response.promise;
  });

  const first = discoverReplies(parent);
  const second = discoverReplies(parent);

  assert.equal(first, second);
  assert.equal(calls, 1);

  response.resolve([reply(parent, 102)]);

  const result = await first;

  assert.equal(cachedReplies(parent), result);
  assert.equal(await discoverReplies(parent), result);
  assert.equal(calls, 1);
});

test('invalidation isolates network, author and hash', async () => {
  const hypersnap = cast(201);
  const farcaster = cast(201, 'farcaster');
  const unrelated = cast(202);

  setReader(async () => []);

  await discoverReplies(hypersnap);
  await discoverReplies(farcaster);
  await discoverReplies(unrelated);

  invalidateHypersnapReplies({
    fid: String(hypersnap.fid),
    hash: hypersnap.hash.toUpperCase()
  });

  assert.equal(cachedReplies(hypersnap), undefined);
  assert.ok(cachedReplies(farcaster));
  assert.ok(cachedReplies(unrelated));
});

test('invalidated pending success joins the newer request', async () => {
  const parent = cast(301);
  const old = deferred();
  const fresh = deferred();

  let calls = 0;

  setReader(() =>
    ++calls === 1 ? old.promise : fresh.promise
  );

  const first = discoverReplies(parent);

  invalidateHypersnapReplies(parent);

  const second = discoverReplies(parent);

  old.resolve([reply(parent, 302)]);

  await Promise.resolve();

  assert.equal(cachedReplies(parent), undefined);
  assert.equal(discoverReplies(parent), second);
  assert.equal(calls, 2);

  fresh.resolve([reply(parent, 303)]);

  const [a, b] = await Promise.all([first, second]);

  assert.equal(a, b);
  assert.equal(a.replies[0].fid, 303);
  assert.equal(cachedReplies(parent), b);
});

test('obsolete request failure does not replace fresh discovery', async () => {
  const parent = cast(401);
  const old = deferred();

  let calls = 0;

  setReader(() =>
    ++calls === 1
      ? old.promise
      : Promise.resolve([reply(parent, 402)])
  );

  const first = discoverReplies(parent);

  invalidateHypersnapReplies(parent);

  const second = discoverReplies(parent);
  const result = await second;

  old.reject(new Error('obsolete request'));

  assert.equal(await first, result);
  assert.equal(calls, 2);
  assert.equal(cachedReplies(parent), result);
});

test('invalidation subscribers are isolated and removable', () => {
  const parent = cast(501);
  const farcaster = cast(501, 'farcaster');

  let calls = 0;

  const broken = subscribeReplyInvalidation(parent, () => {
    throw new Error('subscriber failure');
  });

  const good = subscribeReplyInvalidation(parent, () => {
    calls++;
  });

  const other = subscribeReplyInvalidation(farcaster, () => {
    calls += 100;
  });

  try {
    assert.doesNotThrow(() =>
      invalidateHypersnapReplies(parent)
    );

    assert.equal(calls, 1);

    good();
    good();

    invalidateHypersnapReplies(parent);

    assert.equal(calls, 1);
  } finally {
    broken();
    good();
    other();
  }
});

test('deletion draft freezes normalized parent metadata', () => {
  const parent = cast(601);
  const target = reply(parent, 602);
  const authorization = {};

  target.parent.hash = parent.hash.toUpperCase();

  const draft = createDeletionDraft(
    target,
    String(target.fid),
    authorization
  );

  target.parent.fid = 999;
  target.parent.hash = '0x' + 'ff'.repeat(20);

  assert.deepEqual(draft.parent, {
    fid: '601',
    hash: parent.hash
  });

  assert.ok(Object.isFrozen(draft.parent));
  assert.ok(Object.isFrozen(draft));
  assert.equal(draft.authorization, authorization);
});

test('original casts and malformed or self-referential parents omit parent metadata', () => {
  const target = cast(701);

  for (const parent of [
    undefined,
    { fid: 0, hash: target.hash },
    { fid: 702, hash: 'invalid' },
    { fid: target.fid, hash: target.hash }
  ]) {
    const draft = createDeletionDraft(
      { ...target, parent },
      String(target.fid),
      {}
    );

    assert.equal(draft.parent, undefined);
    assert.equal(draft.target.fid, String(target.fid));
  }
});


test('new earlier replies do not displace the selected reply', () => {
  const parent = cast(801);
  const selected = reply(parent, 804);

  const next = [
    reply(parent, 802),
    reply(parent, 803),
    selected
  ];

  assert.equal(
    reconcileReplyIndex(selected, 0, next),
    2
  );
});

test('selection survives removal of an earlier reply', () => {
  const parent = cast(811);
  const selected = reply(parent, 814);

  const next = [
    reply(parent, 813),
    selected
  ];

  assert.equal(
    reconcileReplyIndex(selected, 2, next),
    1
  );
});

test('removed selection falls back to the nearest valid index', () => {
  const parent = cast(821);
  const selected = reply(parent, 824);

  const next = [
    reply(parent, 822),
    reply(parent, 823)
  ];

  assert.equal(
    reconcileReplyIndex(selected, 2, next),
    1
  );

  assert.equal(
    reconcileReplyIndex(selected, 0, next),
    0
  );
});

test('reply selection binds network and author as well as hash', () => {
  const parent = cast(831);
  const selected = reply(parent, 832);

  const next = [
    { ...selected, network: 'farcaster' },
    { ...selected, fid: 999 },
    selected
  ];

  assert.equal(
    reconcileReplyIndex(selected, 0, next),
    2
  );
});

test('normalized hash preserves selection across fresh objects', () => {
  const parent = cast(841);
  const selected = reply(parent, 842);

  const next = [
    reply(parent, 843),
    {
      ...selected,
      hash: selected.hash.toUpperCase()
    }
  ];

  assert.equal(
    reconcileReplyIndex(selected, 0, next),
    1
  );
});

test('empty lists and missing selections remain bounded', () => {
  const parent = cast(851);
  const next = [reply(parent, 852)];

  assert.equal(reconcileReplyIndex(undefined, 0, []), 0);
  assert.equal(reconcileReplyIndex(undefined, 99, next), 0);
  assert.equal(reconcileReplyIndex(undefined, -1, next), 0);
});
