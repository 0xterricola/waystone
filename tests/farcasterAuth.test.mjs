import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

const { createSessionKey, identityNonce } =
  await import(identityUrl);

const {
  verifyFarcasterProof,
  pollFarcasterSignIn,
  validateFarcasterSignInUrl
} =
  await import(moduleUrl(
    compile('../src/auth/farcaster.ts')
      .replace(/(['"])\.\/identity\1/g,
        JSON.stringify(identityUrl))
  ));

const audience = 'https://0xterricola.github.io/waystone/';
const domain = new URL(audience).host;

async function fixture() {
  const key = await createSessionKey();
  const now = Date.now();

  const proof = {
    network: 'farcaster',
    version: 1,
    publicKey: key.publicKey,
    challenge: key.challenge,
    message: 'mock signed message',
    signature: '0x' + 'ab'.repeat(65)
  };

  const nonce = await identityNonce(
    'farcaster', audience,
    key.publicKey, key.challenge
  );

  const response = {
    isError: false,
    success: true,
    fid: 123,
    data: {
      uri: audience,
      issuedAt: new Date(now - 1000),
      expirationTime: new Date(now + 3600000)
    }
  };

  const client = {
    verifySignInMessage: async args => {
      assert.equal(args.nonce, nonce);
      assert.equal(args.domain, domain);
      assert.equal(args.acceptAuthAddress, true);
      return response;
    }
  };

  return { key, proof, response, client, nonce };
}

test('verified proof establishes network-qualified identity', async () => {
  const { proof, client } = await fixture();
  const result = await verifyFarcasterProof(
    proof, audience, client
  );

  assert.deepEqual(result.identity, {
    network: 'farcaster',
    fid: '123'
  });
});

test('failed signature verification is rejected', async () => {
  const { proof, client, response } = await fixture();
  response.success = false;

  await assert.rejects(
    verifyFarcasterProof(proof, audience, client),
    /verification failed/
  );
});

test('incorrect signed audience is rejected', async () => {
  const { proof, client, response } = await fixture();
  response.data.uri = 'https://example.com/';

  await assert.rejects(
    verifyFarcasterProof(proof, audience, client),
    /Invalid or expired/
  );
});

test('expired authentication is rejected', async () => {
  const { proof, client, response } = await fixture();
  response.data.expirationTime = new Date(Date.now() - 1);

  await assert.rejects(
    verifyFarcasterProof(proof, audience, client),
    /Invalid or expired/
  );
});

test('missing expiration is rejected', async () => {
  const { proof, client, response } = await fixture();
  delete response.data.expirationTime;

  await assert.rejects(
    verifyFarcasterProof(proof, audience, client),
    /Invalid or expired/
  );
});

test('excessive proof lifetime is rejected', async () => {
  const { proof, client, response } = await fixture();

  response.data.expirationTime =
    new Date(Date.now() + 25 * 3600000);

  await assert.rejects(
    verifyFarcasterProof(proof, audience, client),
    /Invalid or expired/
  );
});

test('future issuance is rejected', async () => {
  const { proof, client, response } = await fixture();

  response.data.issuedAt =
    new Date(Date.now() + 60000);

  await assert.rejects(
    verifyFarcasterProof(proof, audience, client),
    /Invalid or expired/
  );
});

test('session public key substitution is rejected', async () => {
  const { proof, client } = await fixture();
  const replacement = await createSessionKey();

  await assert.rejects(
    verifyFarcasterProof({
      ...proof,
      publicKey: replacement.publicKey
    }, audience, client)
  );
});

test('unsafe Farcaster identifier is rejected', async () => {
  const { proof, client, response } = await fixture();
  response.fid = Number.MAX_SAFE_INTEGER + 1;

  await assert.rejects(
    verifyFarcasterProof(proof, audience, client),
    /Invalid Farcaster account/
  );
});

test('cancelled authentication cannot activate a session', async () => {
  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    pollFarcasterSignIn({}, controller.signal),
    { name: 'AbortError' }
  );
});

test('expired login attempt cannot query the relay', async () => {
  await assert.rejects(
    pollFarcasterSignIn(
      { deadline: Date.now() - 1 },
      new AbortController().signal
    ),
    /Sign-in request expired/
  );
});

const TOKEN = 'test-channel-token';
const TRUSTED = 'https://farcaster.xyz/~/siwf';

test('accept current Farcaster destination', () => {
  const url = `${TRUSTED}?channelToken=${TOKEN}`;

  assert.equal(
    validateFarcasterSignInUrl(url, TOKEN),
    url
  );
});

const rejectedDestinations = [
  ['insecure transport',
    `http://farcaster.xyz/~/siwf?channelToken=${TOKEN}`],
  ['foreign origin',
    `https://example.com/~/siwf?channelToken=${TOKEN}`],
  ['deceptive hostname',
    `https://farcaster.xyz.example.com/~/siwf?channelToken=${TOKEN}`],
  ['embedded credentials',
    `https://user@farcaster.xyz/~/siwf?channelToken=${TOKEN}`],
  ['unexpected port',
    `https://farcaster.xyz:8443/~/siwf?channelToken=${TOKEN}`],
  ['unexpected path',
    `https://farcaster.xyz/other?channelToken=${TOKEN}`],
  ['fragment',
    `${TRUSTED}?channelToken=${TOKEN}#redirect`],
  ['missing token', TRUSTED],
  ['substituted token',
    `${TRUSTED}?channelToken=foreign-token`],
  ['duplicate token',
    `${TRUSTED}?channelToken=${TOKEN}&channelToken=${TOKEN}`],
  ['additional redirect parameter',
    `${TRUSTED}?channelToken=${TOKEN}&redirect=https://example.com`],
  ['malformed URL', 'invalid-url'],
  ['relative URL', `/~/siwf?channelToken=${TOKEN}`],
  ['oversized URL',
    `${TRUSTED}?channelToken=${'a'.repeat(2049)}`]
];

for (const [name, url] of rejectedDestinations) {
  test(`reject Farcaster destination: ${name}`, () => {
    assert.throws(
      () => validateFarcasterSignInUrl(url, TOKEN),
      /Farcaster sign-in link/
    );
  });
}

test('reject empty channel token', () => {
  assert.throws(
    () => validateFarcasterSignInUrl(
      `${TRUSTED}?channelToken=`, ''
    ),
    /Farcaster sign-in link/
  );
});

test('reject oversized channel token', () => {
  const token = 'a'.repeat(1025);

  assert.throws(
    () => validateFarcasterSignInUrl(
      `${TRUSTED}?channelToken=${token}`, token
    ),
    /Farcaster sign-in link/
  );
});
