import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { decodeAbiParameters } from 'viem';

const source = readFileSync(
  new URL('../src/auth/reactionAuthorization.ts', import.meta.url),
  'utf8'
);

let { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext
  }
});

outputText = outputText.replace(
  /from\s+['"]viem['"]/g,
  'from ' + JSON.stringify(import.meta.resolve('viem'))
);

const {
  createReactionAuthorization,
  verifyReactionAuthorization
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const owner = privateKeyToAccount(generatePrivateKey());
const other = privateKeyToAccount(generatePrivateKey());

const input = {
  fid: '21024',
  publicKey: '0x' + 'ab'.repeat(32),
  custody: owner.address,
  currentUserNonce: 1795991817,
  timestamp: 180000000
};

async function signatures(value = input, signer = owner) {
  const auth = createReactionAuthorization(value);

  return Promise.all([
    signer.signTypedData(auth.request),
    signer.signTypedData(auth.keyAdd)
  ]);
}

test('authorization requests exact reaction scopes', () => {
  const auth = createReactionAuthorization(input);

  assert.deepEqual(auth.keyAdd.message.scopes, [1, 2, 3, 4, 5, 6]);
  assert.equal(auth.keyAdd.message.ttl, 3600);
  assert.equal(auth.keyAdd.message.keyType, 1);
});

test('authorization uses upstream EIP-712 domain', () => {
  const auth = createReactionAuthorization(input);

  assert.deepEqual(auth.request.domain, {
    name: 'Farcaster KeyAdd',
    version: '1',
    chainId: 1
  });

  assert.deepEqual(auth.request.domain, auth.keyAdd.domain);
});

test('nonce advances by exactly one', () => {
  const auth = createReactionAuthorization(input);
  assert.equal(auth.nonce, 1795991818);
});

test('signature deadline is five minutes', () => {
  const auth = createReactionAuthorization(input);
  assert.equal(auth.deadline, input.timestamp + 300);
});

test('uint64 FID precision is preserved', () => {
  for (const fid of [
    '4294967296',
    '18446744073709551615'
  ]) {
    const auth = createReactionAuthorization({
      ...input, fid
    });

    assert.equal(auth.request.message.requestFid, BigInt(fid));
    assert.equal(auth.keyAdd.message.fid, BigInt(fid));
  }
});

test('invalid FIDs are rejected', () => {
  for (const fid of [
    '0', '-1', '01', '18446744073709551616', 42
  ]) {
    assert.throws(
      () => createReactionAuthorization({ ...input, fid }),
      /FID/
    );
  }
});

test('invalid and exhausted nonces are rejected', () => {
  for (const currentUserNonce of [
    -1, 1.5, NaN, 4294967295
  ]) {
    assert.throws(
      () => createReactionAuthorization({
        ...input, currentUserNonce
      }),
      /nonce/
    );
  }
});

test('valid signatures produce canonical ABI metadata', async () => {
  const [request, custody] = await signatures();

  const result = await verifyReactionAuthorization(
    input, request, custody, input.timestamp
  );

  const [metadata] = decodeAbiParameters(
    [{
      type: 'tuple',
      components: [
        { name: 'requestFid', type: 'uint256' },
        { name: 'requestSigner', type: 'address' },
        { name: 'signature', type: 'bytes' },
        { name: 'deadline', type: 'uint256' }
      ]
    }],
    result.metadata
  );

  assert.equal(metadata.requestFid, 21024n);
  assert.equal(
    metadata.requestSigner.toLowerCase(),
    owner.address.toLowerCase()
  );
  assert.equal(metadata.signature, request);
  assert.equal(metadata.deadline, BigInt(input.timestamp + 300));
  assert.equal(result.custodySignature, custody);
});

test('foreign custody signatures are rejected', async () => {
  const [request, custody] = await signatures(input, other);

  await assert.rejects(
    verifyReactionAuthorization(
      input, request, custody, input.timestamp
    ),
    /custody mismatch/
  );
});

test('substituting either signature fails', async () => {
  const [request, custody] = await signatures();
  const [foreignRequest, foreignCustody] =
    await signatures(input, other);

  for (const pair of [
    [foreignRequest, custody],
    [request, foreignCustody]
  ]) {
    await assert.rejects(
      verifyReactionAuthorization(
        input, ...pair, input.timestamp
      ),
      /custody mismatch/
    );
  }
});

test('mutating authorization fields invalidates signatures', async () => {
  const [request, custody] = await signatures();

  for (const changes of [
    { fid: '21025' },
    { publicKey: '0x' + 'cd'.repeat(32) },
    { currentUserNonce: input.currentUserNonce + 1 }
  ]) {
    await assert.rejects(
      verifyReactionAuthorization(
        { ...input, ...changes },
        request, custody, input.timestamp
      ),
      /custody mismatch/
    );
  }
});

test('expired authorization is rejected', async () => {
  const [request, custody] = await signatures();

  await assert.rejects(
    verifyReactionAuthorization(
      input, request, custody, input.timestamp + 300
    ),
    /expired/
  );
});

test('malformed signatures are rejected', async () => {
  const [request] = await signatures();

  await assert.rejects(
    verifyReactionAuthorization(
      input, request, '0x1234', input.timestamp
    ),
    /signature format/
  );
});


test('legacy four-scope custody signature cannot authorize six scopes', async () => {
  const { privateKeyToAccount } = await import('viem/accounts');

  // Public deterministic test key. Never used for live signing.
  const account = privateKeyToAccount(
    '0x' + '0'.repeat(63) + '1'
  );

  const fixture = {
    ...input,
    custody: account.address
  };

  const auth = createReactionAuthorization(fixture);

  const legacy = {
    ...auth.keyAdd,
    message: {
      ...auth.keyAdd.message,
      scopes: [1, 2, 3, 4]
    }
  };

  const [requestSignature, legacySignature] =
    await Promise.all([
      account.signTypedData(auth.request),
      account.signTypedData(legacy)
    ]);

  await assert.rejects(
    verifyReactionAuthorization(
      fixture,
      requestSignature,
      legacySignature,
      fixture.timestamp + 1
    ),
    /custody mismatch/
  );

  const currentSignature = await account.signTypedData(
    auth.keyAdd
  );

  const verified = await verifyReactionAuthorization(
    fixture,
    requestSignature,
    currentSignature,
    fixture.timestamp + 1
  );

  assert.equal(verified.nonce, auth.nonce);
  assert.equal(verified.deadline, auth.deadline);
});
