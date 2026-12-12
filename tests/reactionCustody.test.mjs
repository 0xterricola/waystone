import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { decodeFunctionData, parseAbi } from 'viem';

function moduleUrl(path, imports = {}) {
  const source = readFileSync(
    new URL(path, import.meta.url), 'utf8'
  );

  let { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext
    }
  });

  for (const [name, url] of Object.entries(imports)) {
    outputText = outputText.replaceAll(
      "'" + name + "'",
      JSON.stringify(url)
    ).replaceAll(
      '"' + name + '"',
      JSON.stringify(url)
    );
  }

  return 'data:text/javascript;base64,' +
    Buffer.from(outputText).toString('base64');
}

const identity = moduleUrl('../src/auth/identity.ts');

const registry = moduleUrl(
  '../src/auth/hypersnapRegistry.ts',
  { './identity': identity }
);

const { createReactionCustodyVerifier } = await import(
  moduleUrl('../src/auth/reactionCustody.ts', {
    './identity': identity,
    './hypersnapRegistry': registry,
    viem: import.meta.resolve('viem')
  })
);

const ADDRESS = '0x' + 'ab'.repeat(20);
const OTHER = '0x' + 'cd'.repeat(20);

const signal = () => new AbortController().signal;

const json = (value, status = 200) =>
  new Response(JSON.stringify(value), { status });

const legacy = {
  fid: 21024,
  type: 'EVENT_TYPE_ID_REGISTER',
  chainId: 10,
  idRegisterEventBody: {
    eventType: 'Register',
    to: ADDRESS
  }
};

function fixture({
  custody = ADDRESS,
  chain = '0xa',
  change = value => value
} = {}) {
  const calls = [];

  const api = createReactionCustodyVerifier(
    async (url, init) => {
      calls.push({ url, init });

      if (url === 'https://mainnet.optimism.io') {
        const request = JSON.parse(init.body);

        return json({
          jsonrpc: '2.0',
          id: request.id,
          result: request.method === 'eth_chainId'
            ? chain
            : '0x' + '0'.repeat(24) + custody.slice(2)
        });
      }

      const parsed = new URL(url);

      const record = parsed.pathname === '/v1/nativeAccount'
        ? {
            fid: parsed.searchParams.get('fid'),
            custodyAddress: ADDRESS
          }
        : structuredClone(legacy);

      return json(change(record, url));
    }
  );

  return { api, calls };
}

test('legacy verification requires both nodes and Optimism', async () => {
  const { api, calls } = fixture();

  assert.deepEqual(
    await api.verify('21024', ADDRESS, signal()),
    {
      kind: 'legacy',
      fid: '21024',
      custody: ADDRESS
    }
  );

  assert.equal(calls.length, 4);

  const rpc = calls.filter(
    call => call.url === 'https://mainnet.optimism.io'
  );

  assert.equal(rpc.length, 2);

  const request = JSON.parse(rpc[1].init.body);

  assert.equal(request.method, 'eth_call');
  assert.equal(request.params[1], 'latest');

  assert.equal(
    request.params[0].to.toLowerCase(),
    '0x00000000fc6c5f01fc30151999387bb99a9f489b'
  );

  const decoded = decodeFunctionData({
    abi: parseAbi([
      'function custodyOf(uint256 fid) view returns (address)'
    ]),
    data: request.params[0].data
  });

  assert.equal(decoded.functionName, 'custodyOf');
  assert.equal(decoded.args[0], 21024n);
});

test('native custody uses FID lookup without Optimism', async () => {
  const { api, calls } = fixture();

  const result = await api.verify(
    '4294967296', ADDRESS, signal()
  );

  assert.equal(result.kind, 'native');
  assert.equal(result.fid, '4294967296');
  assert.equal(calls.length, 2);

  for (const call of calls) {
    assert.match(
      call.url,
      /nativeAccount\?fid=4294967296$/
    );
    assert.equal(call.init.method, 'GET');
  }
});

test('native uint64 identifiers remain exact', async () => {
  const { api } = fixture();

  const fid = '18446744073709551615';

  assert.equal(
    (await api.verify(fid, ADDRESS, signal())).fid,
    fid
  );
});

test('historical legacy custody cannot authorize', async () => {
  const { api } = fixture({ custody: OTHER });

  await assert.rejects(
    api.verify('21024', ADDRESS, signal()),
    /on-chain custody mismatch/
  );
});

test('wrong RPC chain prevents authorization', async () => {
  const { api } = fixture({ chain: '0x1' });

  await assert.rejects(
    api.verify('21024', ADDRESS, signal()),
    /Unexpected custody RPC chain/
  );
});

test('zero on-chain custody cannot authorize', async () => {
  const { api } = fixture({
    custody: '0x' + '0'.repeat(40)
  });

  await assert.rejects(
    api.verify('21024', ADDRESS, signal()),
    /on-chain custody mismatch/
  );
});

test('registry FID substitution is rejected', async () => {
  const { api } = fixture({
    change: record => ({ ...record, fid: 42 })
  });

  await assert.rejects(
    api.verify('21024', ADDRESS, signal()),
    /Custody FID mismatch/
  );
});

test('native node disagreement is rejected', async () => {
  const { api } = fixture({
    change: (record, url) =>
      url.includes('imgnai')
        ? { ...record, custodyAddress: OTHER }
        : record
  });

  await assert.rejects(
    api.verify('4294967296', ADDRESS, signal()),
    /custody mismatch/
  );
});

test('unavailable registry fails closed', async () => {
  const api = createReactionCustodyVerifier(
    async () => json({}, 503)
  );

  await assert.rejects(
    api.verify('21024', ADDRESS, signal()),
    /HTTP 503/
  );
});

test('malformed RPC response fails closed', async () => {
  const api = createReactionCustodyVerifier(
    async url => url.includes('optimism')
      ? json({ result: '0xa' })
      : json(legacy)
  );

  await assert.rejects(
    api.verify('21024', ADDRESS, signal()),
    /Invalid custody RPC result/
  );
});

test('invalid input performs no requests', async () => {
  const { api, calls } = fixture();

  for (const fid of [
    '0', '-1', '42&fid=9',
    '18446744073709551616'
  ]) {
    await assert.rejects(
      api.verify(fid, ADDRESS, signal())
    );
  }

  await assert.rejects(
    api.verify('21024', '0x1234', signal())
  );

  assert.equal(calls.length, 0);
});

test('pre-aborted verification performs no requests', async () => {
  const { api, calls } = fixture();
  const controller = new AbortController();

  controller.abort();

  await assert.rejects(
    api.verify('21024', ADDRESS, controller.signal)
  );

  assert.equal(calls.length, 0);
});

test('all requests use restricted transport options', async () => {
  const { api, calls } = fixture();

  await api.verify('21024', ADDRESS, signal());

  for (const { init } of calls) {
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.referrerPolicy, 'no-referrer');
    assert.ok(init.signal instanceof AbortSignal);
  }
});
