import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { recoverMessageAddress } from 'viem';
import {
  generatePrivateKey,
  privateKeyToAccount
} from 'viem/accounts';
import ts from 'typescript';

function compile(path) {
  return ts.transpileModule(
    readFileSync(new URL(path, import.meta.url), 'utf8'),
    {
      compilerOptions: {
        target: ts.ScriptTarget.ES2020,
        module: ts.ModuleKind.ESNext
      }
    }
  ).outputText;
}

function moduleUrl(source) {
  return 'data:text/javascript;base64,' +
    Buffer.from(source).toString('base64');
}

const identityUrl = moduleUrl(
  compile('../src/auth/identity.ts')
);

const { createSessionKey } = await import(identityUrl);

const registryUrl = moduleUrl(
  compile('../src/auth/hypersnapRegistry.ts')
    .replace(/(['"])\.\/identity\1/g,
      JSON.stringify(identityUrl))
);

const viemUrl = import.meta.resolve('viem');

const {
  buildHypersnapMessage,
  verifyHypersnapProof
} = await import(moduleUrl(
  compile('../src/auth/hypersnap.ts')
    .replace(/(['"])\.\/identity\1/g,
      JSON.stringify(identityUrl))
    .replace(/(['"])\.\/hypersnapRegistry\1/g,
      JSON.stringify(registryUrl))
    .replace(/(['"])viem\1/g,
      JSON.stringify(viemUrl))
));

const audience =
  'https://0xterricola.github.io/waystone/';

async function fixture() {
  const account = privateKeyToAccount(
    generatePrivateKey()
  );

  const key = await createSessionKey();
  const issuedAt = Date.now() - 1000;

  const unsigned = {
    network: 'hypersnap',
    version: 1,
    fid: '4294967296',
    address: account.address.toLowerCase(),
    publicKey: key.publicKey,
    challenge: key.challenge,
    issuedAt,
    expiresAt: issuedAt + 3600000
  };

  const message = await buildHypersnapMessage(
    unsigned, audience
  );

  const signature = await account.signMessage({
    message
  });

  return {
    account,
    key,
    message,
    proof: { ...unsigned, signature }
  };
}

test('real wallet signature recovers custody address', async () => {
  const { account, message, proof } = await fixture();

  const recovered = await recoverMessageAddress({
    message,
    signature: proof.signature
  });

  assert.equal(
    recovered.toLowerCase(),
    account.address.toLowerCase()
  );
});

test('authentication message is deterministic', async () => {
  const { proof, message } = await fixture();

  assert.equal(
    await buildHypersnapMessage(proof, audience),
    message
  );
});

test('modified account invalidates signature', async () => {
  const { proof } = await fixture();

  await assert.rejects(
    verifyHypersnapProof(
      { ...proof, fid: '4294967297' },
      audience,
      new AbortController().signal
    ),
    /Wallet signature mismatch/
  );
});

test('session key substitution invalidates signature', async () => {
  const { proof } = await fixture();
  const replacement = await createSessionKey();

  await assert.rejects(
    verifyHypersnapProof(
      { ...proof, publicKey: replacement.publicKey },
      audience,
      new AbortController().signal
    ),
    /Wallet signature mismatch/
  );
});

test('different audience invalidates signature', async () => {
  const { proof } = await fixture();

  await assert.rejects(
    verifyHypersnapProof(
      proof,
      'https://example.com/',
      new AbortController().signal
    ),
    /Wallet signature mismatch/
  );
});

test('modified expiration invalidates signature', async () => {
  const { proof } = await fixture();

  await assert.rejects(
    verifyHypersnapProof(
      { ...proof, expiresAt: proof.expiresAt + 1000 },
      audience,
      new AbortController().signal
    ),
    /Wallet signature mismatch/
  );
});

test('expired proof is rejected', async () => {
  const { proof } = await fixture();

  await assert.rejects(
    verifyHypersnapProof({
      ...proof,
      issuedAt: Date.now() - 10000,
      expiresAt: Date.now() - 1000
    }, audience, new AbortController().signal),
    /Invalid or expired/
  );
});

test('foreign wallet signature is rejected', async () => {
  const { proof, message } = await fixture();

  const other = privateKeyToAccount(
    generatePrivateKey()
  );

  const signature = await other.signMessage({
    message
  });

  await assert.rejects(
    verifyHypersnapProof(
      { ...proof, signature },
      audience,
      new AbortController().signal
    ),
    /Wallet signature mismatch/
  );
});

test('insecure authentication audience is rejected', async () => {
  const { proof } = await fixture();

  await assert.rejects(
    buildHypersnapMessage(proof, 'http://example.com/'),
    /requires HTTPS/
  );
});

test('cancelled verification is rejected', async () => {
  const { proof } = await fixture();

  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    verifyHypersnapProof(
      proof, audience, controller.signal
    ),
    { name: 'AbortError' }
  );
});

function mockRegistry(t, proof, mode = 'valid') {
  const calls = [];

  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    calls.push(url);

    assert.ok([
      'haatz.quilibrium.com',
      'hypersnap.imgnai.com'
    ].includes(url.hostname));

    if (
      mode === 'unavailable' &&
      url.hostname === 'hypersnap.imgnai.com'
    ) {
      throw new Error('Node unavailable');
    }

    if (
      url.pathname === '/v1/onChainIdRegistryEventByAddress'
    ) {
      return Response.json({
        error_detail:
          'status: NotFound, message: "no id-registry event for address"'
      }, { status: 400 });
    }

    assert.equal(url.pathname, '/v1/nativeAccount');
    assert.equal(
      url.searchParams.get('custody'),
      proof.address
    );

    if (mode === 'missing') {
      return Response.json({
        error_detail:
          'status: NotFound, message: "native account not found"'
      }, { status: 400 });
    }

    const fid =
      mode === 'conflict' &&
      url.hostname === 'hypersnap.imgnai.com'
        ? '4294967297'
        : proof.fid;

    return Response.json({
      fid,
      custodyAddress: proof.address
    });
  });

  return calls;
}

test('valid signed proof and registry agreement authenticate', async t => {
  const { proof } = await fixture();
  const calls = mockRegistry(t, proof);

  const verified = await verifyHypersnapProof(
    proof, audience, new AbortController().signal
  );

  assert.deepEqual(verified.identity, {
    network: 'hypersnap',
    fid: proof.fid
  });

  assert.equal(verified.expiresAt, proof.expiresAt);
  assert.equal(calls.length, 4);
});

test('conflicting registry responses prevent authentication', async t => {
  const { proof } = await fixture();
  mockRegistry(t, proof, 'conflict');

  await assert.rejects(
    verifyHypersnapProof(
      proof, audience, new AbortController().signal
    ),
    /Conflicting registry ownership/
  );
});

test('unavailable registry node prevents authentication', async t => {
  const { proof } = await fixture();
  mockRegistry(t, proof, 'unavailable');

  await assert.rejects(
    verifyHypersnapProof(
      proof, audience, new AbortController().signal
    ),
    /Node unavailable/
  );
});

test('unregistered wallet cannot authenticate', async t => {
  const { proof } = await fixture();
  mockRegistry(t, proof, 'missing');

  await assert.rejects(
    verifyHypersnapProof(
      proof, audience, new AbortController().signal
    ),
    /No Hypersnap account found/
  );
});

test('invalid signatures do not contact registry nodes', async t => {
  const { proof } = await fixture();
  const calls = mockRegistry(t, proof);

  await assert.rejects(
    verifyHypersnapProof(
      { ...proof, fid: '4294967298' },
      audience,
      new AbortController().signal
    ),
    /Wallet signature mismatch/
  );

  assert.equal(calls.length, 0);
});
