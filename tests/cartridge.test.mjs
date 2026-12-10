import assert from 'node:assert/strict';
import { test } from 'node:test';
import { File } from 'node:buffer';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/cartridges/cartridge.ts', import.meta.url),
  'utf8'
);

const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext
  }
});

const {
  parseCartridge,
  cartridgeIdentity,
  findDuplicateCartridge,
  importCartridge,
  importCartridgeFile,
  getExchangeCatalog,
  installCatalogCartridge,
  loadLibrary,
  saveLibrary
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const base = {
  format: 'caster-list',
  version: 1,
  name: 'Forest World',
  network: 'combined',
  accounts: [8004, 42]
};

const limit = 256 * 1024;

test('valid legacy cartridge', () => {
  assert.deepEqual(parseCartridge(base), base);
});

test('account deduplication preserves order', () => {
  assert.deepEqual(
    parseCartridge({
      ...base, accounts: [8004, 42, 8004]
    }).accounts,
    [8004, 42]
  );
});

const invalidFormats = [
  ['null', null],
  ['array', []],
  ['wrong format', { ...base, format: 'unknown' }],
  ['wrong version', { ...base, version: 2 }],
  ['empty name', { ...base, name: ' ' }],
  ['long name', { ...base, name: 'x'.repeat(61) }],
  ['wrong network', { ...base, network: 'unknown' }],
  ['empty accounts', { ...base, accounts: [] }],
  ['zero account', { ...base, accounts: [0] }],
  ['negative account', { ...base, accounts: [-1] }],
  ['fractional account', { ...base, accounts: [1.5] }],
  ['string account', { ...base, accounts: ['42'] }],
  ['unsafe account', { ...base, accounts: [2 ** 53] }],
  ['too many accounts', {
    ...base, accounts: Array(1001).fill(1)
  }],
  ['invalid reply filter', {
    ...base, hideReplies: 'false'
  }]
];

for (const [name, value] of invalidFormats) {
  test(`reject format: ${name}`, () => {
    assert.throws(() => parseCartridge(value));
  });
}

for (const network of [
  'combined', 'farcaster', 'hypersnap'
]) {
  test(`accept network: ${network}`, () => {
    assert.equal(
      parseCartridge({ ...base, network }).network,
      network
    );
  });
}

test('accept large safe account ID', () => {
  assert.deepEqual(
    parseCartridge({
      ...base, accounts: [4294967354]
    }).accounts,
    [4294967354]
  );
});

const enriched = {
  ...base,
  description: 'A quiet corner of the social web.',
  author: 'terricola',
  emoji: '🌲',
  homepage: 'https://example.com',
  customField: { revision: 1 }
};

test('preserve valid and unknown metadata', () => {
  assert.deepEqual(parseCartridge(enriched), enriched);
});

const invalidMetadata = [
  ['description', 42],
  ['description', 'x'.repeat(501)],
  ['author', {}],
  ['author', 'x'.repeat(101)],
  ['emoji', false],
  ['emoji', 'x'.repeat(33)],
  ['homepage', 'http://example.com'],
  ['homepage', 'javascript:alert(1)'],
  ['homepage', 'data:text/html,test'],
  ['homepage', 'https://user:pass@example.com'],
  ['homepage', 'invalid-url'],
  ['homepage', 'https://example.com/' + 'x'.repeat(2048)]
];

for (const [i, [field, value]] of invalidMetadata.entries()) {
  test(`discard invalid metadata: ${field} (${i})`, () => {
    assert.deepEqual(
      parseCartridge({ ...base, [field]: value }),
      base
    );
  });
}

const identities = [
  ['identical', {}, true],
  ['renamed', { name: 'Another World' }, true],
  ['reordered', { accounts: [42, 8004] }, true],
  ['repeated', { accounts: [42, 8004, 42] }, true],
  ['metadata', { emoji: '🌲' }, true],
  ['explicit false', { hideReplies: false }, true],
  ['different network', { network: 'farcaster' }, false],
  ['different filter', { hideReplies: true }, false],
  ['different members', { accounts: [8004, 43] }, false],
  ['additional member', { accounts: [8004, 42, 43] }, false]
];

for (const [name, changes, same] of identities) {
  test(`semantic identity: ${name}`, () => {
    const candidate = { ...base, ...changes };

    assert.equal(
      findDuplicateCartridge([base], candidate),
      same ? base : undefined
    );
  });
}

test('identity does not mutate account ordering', () => {
  cartridgeIdentity(base);
  assert.deepEqual(base.accounts, [8004, 42]);
});

test('empty library has no duplicates', () => {
  assert.equal(findDuplicateCartridge([], base), undefined);
});

test('JSON import round-trip', async () => {
  assert.deepEqual(
    await importCartridge(JSON.stringify(enriched)),
    enriched
  );
});

test('reject insecure URL', async () => {
  await assert.rejects(
    importCartridge('http://example.com/list.json'),
    /HTTPS required/
  );
});

test('reject URL credentials', async () => {
  await assert.rejects(
    importCartridge('https://user:pass@example.com'),
    /credentials/
  );
});

test('reject oversized JSON', async () => {
  await assert.rejects(
    importCartridge(JSON.stringify({
      ...base, extra: 'x'.repeat(limit)
    })),
    /256 KiB/
  );
});

test('local file round-trip', async () => {
  const file = new File(
    [JSON.stringify(enriched, null, 2)],
    'world.json'
  );

  assert.deepEqual(
    await importCartridgeFile(file),
    enriched
  );
});

const badFiles = [
  ['empty', new File([], 'empty.json')],
  ['malformed', new File(['{'], 'broken.json')],
  ['invalid schema', new File(['{}'], 'invalid.json')],
  ['oversized', new File([
    'x'.repeat(limit + 1)
  ], 'large.json')],
  ['invalid UTF-8', new File([
    new Uint8Array([255, 254])
  ], 'encoding.json')]
];

for (const [name, file] of badFiles) {
  test(`reject file: ${name}`, async () => {
    await assert.rejects(importCartridgeFile(file));
  });
}

function response(body, options = {}, url = 'https://example.com') {
  const result = new Response(body, options);
  Object.defineProperty(result, 'url', { value: url });
  return result;
}

test('remote JSON import', async t => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.credentials, 'omit');
    assert.equal(options.referrerPolicy, 'no-referrer');
    assert.ok(options.signal instanceof AbortSignal);

    return response(JSON.stringify(enriched));
  });

  assert.deepEqual(
    await importCartridge('https://example.com/world.json'),
    enriched
  );
});

for (const suffix of ['', '/']) {
  test(`TabbyCats short link: ${suffix || 'standard'}`, async t => {
    t.mock.method(globalThis, 'fetch', async url => {
      assert.equal(
        url.href,
        'https://tabbycats.party/f/Abcd1234.json'
      );
      return response(JSON.stringify(base));
    });

    await importCartridge(
      'https://tabbycats.party/f/Abcd1234' + suffix
    );
  });
}

test('reject remote HTTP error', async t => {
  t.mock.method(globalThis, 'fetch', async () =>
    response('Not found', { status: 404 })
  );

  await assert.rejects(
    importCartridge('https://example.com'),
    /404/
  );
});

test('reject insecure final response URL', async t => {
  t.mock.method(globalThis, 'fetch', async () =>
    response(JSON.stringify(base), {}, 'http://example.com')
  );

  await assert.rejects(
    importCartridge('https://example.com'),
    /HTTPS required/
  );
});

test('reject oversized content-length', async t => {
  t.mock.method(globalThis, 'fetch', async () =>
    response('{}', {
      headers: { 'content-length': String(limit + 1) }
    })
  );

  await assert.rejects(
    importCartridge('https://example.com'),
    /256 KiB/
  );
});

test('reject oversized streamed response', async t => {
  let cancelled = false;

  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(limit));
      controller.enqueue(new Uint8Array(1));
    },
    cancel() {
      cancelled = true;
    }
  });

  t.mock.method(globalThis, 'fetch', async () =>
    response(stream)
  );

  await assert.rejects(
    importCartridge('https://example.com'),
    /256 KiB/
  );

  assert.equal(cancelled, true);
});

test('reject invalid remote UTF-8', async t => {
  t.mock.method(globalThis, 'fetch', async () =>
    response(new Uint8Array([255, 254]))
  );

  await assert.rejects(
    importCartridge('https://example.com')
  );
});

test('propagate network failure', async t => {
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Network unavailable');
  });

  await assert.rejects(
    importCartridge('https://example.com'),
    /Network unavailable/
  );
});

test('library persistence round-trip', () => {
  const storage = new Map();

  globalThis.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value)
  };

  try {
    saveLibrary([enriched]);
    assert.deepEqual(loadLibrary(), [enriched]);

    storage.set('waystone:cartridges:v1', 'invalid');
    assert.deepEqual(loadLibrary(), []);
  } finally {
    delete globalThis.localStorage;
  }
});

test('first launch initializes starter cartridges', () => {
  const storage = new Map();

  globalThis.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value)
  };

  try {
    const library = loadLibrary();

    assert.equal(library.length, 2);
    assert.equal(library[0].name, 'poidh top 100');
    assert.equal(library[0].accounts.length, 73);
    assert.equal(library[0].curator.username, 'kenny');

    assert.equal(library[1].name, "Who's Paying");
    assert.equal(library[1].accounts.length, 13);
    assert.equal(library[1].curator.username, 'coolhat');

    assert.deepEqual(loadLibrary(), library);

    for (const item of library) {
      assert.deepEqual(parseCartridge(item), item);
      assert.ok(item.proof.signature);
    }
  } finally {
    delete globalThis.localStorage;
  }
});

test('removed starter cartridges remain removed', () => {
  const storage = new Map();

  globalThis.localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value)
  };

  try {
    const library = loadLibrary();

    saveLibrary([library[1]]);
    assert.deepEqual(loadLibrary(), [library[1]]);

    saveLibrary([]);
    assert.deepEqual(loadLibrary(), []);
  } finally {
    delete globalThis.localStorage;
  }
});


test('Exchange catalog contains validated community cartridges', () => {
  const catalog = getExchangeCatalog();

  assert.equal(catalog.length, 2);
  assert.equal(catalog[0].name, 'poidh top 100');
  assert.equal(catalog[1].name, "Who's Paying");

  for (const cartridge of catalog) {
    assert.deepEqual(parseCartridge(cartridge), cartridge);
    assert.ok(cartridge.proof.signature);
  }
});

test('Exchange catalog returns independent snapshots', () => {
  const catalog = getExchangeCatalog();

  catalog[0].accounts.length = 0;
  catalog[0].name = 'Modified';

  const fresh = getExchangeCatalog();

  assert.equal(fresh[0].accounts.length, 73);
  assert.equal(fresh[0].name, 'poidh top 100');
});

test('Exchange detects already-installed cartridges', () => {
  const catalog = getExchangeCatalog();

  for (const cartridge of catalog) {
    assert.ok(findDuplicateCartridge(catalog, cartridge));
  }

  assert.ok(!findDuplicateCartridge([], catalog[0]));
});


test('Exchange installs a cartridge and selects its Atlas position', () => {
  const catalog = getExchangeCatalog();
  const original = [catalog[0]];
  let persisted;

  const result = installCatalogCartridge(
    original,
    catalog[1],
    items => { persisted = items; }
  );

  assert.equal(original.length, 1);
  assert.equal(result.library.length, 2);
  assert.equal(result.selection, 2);
  assert.equal(result.alreadyInstalled, false);
  assert.deepEqual(result.library, persisted);
  assert.deepEqual(result.cartridge, catalog[1]);
});

test('Exchange duplicate installation does not write storage', () => {
  const catalog = getExchangeCatalog();

  const result = installCatalogCartridge(
    catalog,
    catalog[0],
    () => { throw new Error('Unexpected storage write'); }
  );

  assert.equal(result.alreadyInstalled, true);
  assert.equal(result.selection, 1);
  assert.equal(result.library, catalog);
  assert.equal(result.cartridge, catalog[0]);
});

test('Exchange can reinstall an explicitly removed cartridge', () => {
  const catalog = getExchangeCatalog();

  const result = installCatalogCartridge(
    [],
    catalog[0],
    () => {}
  );

  assert.equal(result.selection, 1);
  assert.equal(result.library.length, 1);
  assert.equal(result.alreadyInstalled, false);
});

test('Exchange storage failure leaves original library unchanged', () => {
  const catalog = getExchangeCatalog();
  const original = [catalog[0]];

  assert.throws(() =>
    installCatalogCartridge(
      original,
      catalog[1],
      () => { throw new Error('Storage unavailable'); }
    ),
    /Storage unavailable/
  );

  assert.deepEqual(original, [catalog[0]]);
});

test('Exchange rejects invalid cartridges before persistence', () => {
  const candidate = {
    ...getExchangeCatalog()[0],
    accounts: []
  };

  let writes = 0;

  assert.throws(() =>
    installCatalogCartridge(
      [],
      candidate,
      () => { writes++; }
    )
  );

  assert.equal(writes, 0);
});
