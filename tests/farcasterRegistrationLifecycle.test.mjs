import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { blake3 } from '@noble/hashes/blake3';
import { encodeFunctionData } from 'viem';
import {
  generatePrivateKey,
  privateKeyToAccount
} from 'viem/accounts';

// Prevent accidental external network access.
const originalFetch = globalThis.fetch;
const originalSetTimeout = globalThis.setTimeout;

let unexpectedFetches = 0;

globalThis.fetch = async () => {
  unexpectedFetches++;
  throw new Error('External network access forbidden');
};

// Keep actual reconciliation delays, but do not keep
// Node alive for authorization and recovery timers.
globalThis.setTimeout = (...args) => {
  const timer = originalSetTimeout(...args);

  if (Number(args[1]) >= 60000) {
    timer.unref();
  }

  return timer;
};

after(() => {
  globalThis.fetch = originalFetch;
  globalThis.setTimeout = originalSetTimeout;

  assert.equal(unexpectedFetches, 0);
});

const compiled = await build({
  stdin: {
    contents: `
      export {
        createFarcasterRegistration
      } from './src/auth/farcasterRegistration';

      export {
        createReactionAuthorization,
        verifyReactionAuthorization
      } from './src/auth/reactionAuthorization';

      export {
        createSessionKey
      } from './src/auth/identity';

      export {
        createReactionRegistration
      } from './src/auth/reactionRegistration';

      export {
        createReactionCustodyVerifier
      } from './src/auth/reactionCustody';

      export {
        createReactionSignerApi
      } from './src/auth/reactionSignerApi';

      export {
        createReactionSubmission
      } from './src/protocol/reactionSubmission';

      export {
        createReactionStateApi
      } from './src/protocol/reactionStateApi';
    `,
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
  logLevel: 'silent',

  // WalletConnect is deliberately unavailable.
  // Every other lifecycle dependency remains real.
  plugins: [{
    name: 'offline-wallet-boundary',

    setup(build) {
      build.onResolve(
        { filter: /^\.\/walletConnect$/ },
        () => ({
          path: 'walletConnect',
          namespace: 'offline-wallet'
        })
      );

      build.onLoad(
        { filter: /.*/, namespace: 'offline-wallet' },
        () => ({
          contents: `
            export async function
              approveReactionKeyWithWalletConnect() {
                throw new Error(
                  'Live wallet interaction forbidden'
                );
              }
          `,
          loader: 'js'
        })
      );
    }
  }]
});

const {
  createFarcasterRegistration,
  createReactionAuthorization,
  verifyReactionAuthorization,
  createSessionKey,
  createReactionRegistration,
  createReactionCustodyVerifier,
  createReactionSignerApi,
  createReactionSubmission,
  createReactionStateApi
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const FID = '21024';

const TARGET = Object.freeze({
  fid: '4167',
  hash: '0x' + 'ab'.repeat(20)
});

const MAINNET = 'FARCASTER_NETWORK_MAINNET';

const SNAP = 'https://snap.farcaster.xyz:3381';
const CRACKLE = 'https://crackle.farcaster.xyz:3381';
const OP = 'https://mainnet.optimism.io';

const HAATZ = 'https://haatz.quilibrium.com';
const IMGNAI = 'https://hypersnap.imgnai.com';

const REGISTRY =
  '0x00000000Fc6c5F01Fc30151999387Bb99A9f489b';

const SCOPES = [
  'MESSAGE_TYPE_CAST_ADD',
  'MESSAGE_TYPE_CAST_REMOVE',
  'MESSAGE_TYPE_REACTION_ADD',
  'MESSAGE_TYPE_REACTION_REMOVE',
  'MESSAGE_TYPE_LINK_ADD',
  'MESSAGE_TYPE_LINK_REMOVE'
];

const signal = () => new AbortController().signal;

const json = (value, status = 200) =>
  new Response(JSON.stringify(value), {
    status,
    headers: {
      'Content-Type': 'application/json'
    }
  });

const hex = bytes =>
  '0x' + Buffer.from(bytes).toString('hex');

function decodeFields(bytes) {
  assert.ok(bytes instanceof Uint8Array);

  let offset = 0;

  function varint() {
    let value = 0n;
    let shift = 0n;

    for (let i = 0; i < 10; i++) {
      assert.ok(offset < bytes.length);

      const byte = bytes[offset++];

      value |= BigInt(byte & 127) << shift;

      if (!(byte & 128)) {
        assert.ok(value <= BigInt(Number.MAX_SAFE_INTEGER));
        return Number(value);
      }

      shift += 7n;
    }

    throw new Error('Invalid protobuf varint');
  }

  const fields = new Map();

  while (offset < bytes.length) {
    const tag = varint();
    const field = Math.floor(tag / 8);
    const wire = tag % 8;

    assert.ok(field > 0);
    assert.ok(!fields.has(field));

    if (wire === 0) {
      fields.set(field, varint());
    } else if (wire === 2) {
      const length = varint();

      assert.ok(offset + length <= bytes.length);

      fields.set(
        field,
        bytes.slice(offset, offset + length)
      );

      offset += length;
    } else {
      throw new Error('Unexpected protobuf wire type');
    }
  }

  return fields;
}

async function verifyEnvelope(bytes) {
  const envelope = decodeFields(bytes);

  assert.deepEqual(
    [...envelope.keys()], [1, 2, 3, 4, 5, 6, 7]
  );

  const data = envelope.get(1);
  const digest = envelope.get(2);
  const signature = envelope.get(4);
  const signer = envelope.get(6);

  assert.equal(envelope.get(3), 1);
  assert.equal(envelope.get(5), 1);

  assert.deepEqual(data, envelope.get(7));
  assert.deepEqual(
    digest,
    blake3(data, { dkLen: 20 })
  );

  assert.equal(signature.length, 64);
  assert.equal(signer.length, 32);

  const key = await crypto.subtle.importKey(
    'raw', signer, 'Ed25519', false, ['verify']
  );

  assert.equal(
    await crypto.subtle.verify(
      'Ed25519', key, signature, digest
    ),
    true
  );

  const message = decodeFields(data);

  assert.equal(String(message.get(2)), FID);
  assert.equal(message.get(4), 1);

  return {
    message,
    publicKey: hex(signer),
    hash: hex(digest),
    signature: Buffer.from(signature).toString('base64')
  };
}

async function fixture(t, options = {}) {
  const network = options.network ?? 'farcaster';

  assert.ok(['farcaster', 'hypersnap'].includes(network));

  const [primary, secondary] = network === 'farcaster'
    ? [SNAP, CRACKLE]
    : [HAATZ, IMGNAI];

  // Shared custody is permitted in isolation tests.
  // Synthetic private keys are never exported or logged.
  const owner = options.owner ??
    privateKeyToAccount(generatePrivateKey());

  const custody = owner.address.toLowerCase();
  const sessionKey = await createSessionKey();

  const session = {
    identity: {
      network: 'farcaster',
      fid: FID
    },
    expiresAt: Date.now() + 86400000,
    key: sessionKey,
    proof: {
      network: 'farcaster',
      version: 1,
      publicKey: sessionKey.publicKey,
      challenge: sessionKey.challenge,
      message: 'Synthetic offline SIWF fixture',
      signature: '0x' + 'ab'.repeat(65)
    }
  };

  if (network === 'hypersnap') {
    session.identity.network = 'hypersnap';

    session.proof = {
      network: 'hypersnap',
      fid: FID,
      address: custody,
      expiresAt: session.expiresAt
    };
  }

  let currentSession = session;

  const casts = new Map();
  const reactions = new Map();
  const relationships = new Map();
  const removals = [];

  const castId = (fid, hash) => `${fid}:${hash}`;

  casts.set(castId(TARGET.fid, TARGET.hash), {
    hash: TARGET.hash,
    data: {
      fid: Number(TARGET.fid),
      type: 'MESSAGE_TYPE_CAST_ADD',
      network: MAINNET
    }
  });

  function missing(kind) {
    return json({
      error: `Failed to get ${kind}`,
      error_detail:
        'status: NotFound, message: "cast not found", ' +
        'details: [], metadata: MetadataMap { headers: {} }'
    }, 400);
  }

  let approval;
  let approvalInput;
  let registeredSigner;
  let removed = false;

  let userNonce = 7;
  let requesterNonce = 2;

  let nonceReads = 0;
  let approvals = 0;
  let addLag = options.addLag ?? 0;
  let removalLag = options.removalLag ?? 0;
  let splitRegistration = !!options.splitRegistration;

  const calls = [];
  const submissions = [];
  const violations = [];

  t.after(() => {
    assert.deepEqual(violations, []);
  });

  function absentSigner() {
    return json({
      error: 'Failed to get signer',
      error_detail:
        'status: NotFound, message: "Active signer not found", ' +
        'details: [], metadata: MetadataMap { headers: {} }'
    }, 400);
  }

  async function route(input, init) {
    const url = new URL(input);

    assert.ok(
      [primary, secondary, OP].includes(url.origin),
      'Unexpected network destination'
    );

    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');

    calls.push({
      origin: url.origin,
      path: url.pathname,
      method: init.method
    });

    if (url.origin === OP) {
      assert.equal(init.method, 'POST');

      const request = JSON.parse(init.body);

      if (request.method === 'eth_chainId') {
        return json({
          jsonrpc: '2.0',
          id: request.id,
          result: '0xa'
        });
      }

      assert.equal(request.method, 'eth_call');

      const [call, block] = request.params;

      assert.equal(
        call.to.toLowerCase(),
        REGISTRY.toLowerCase()
      );

      assert.equal(block, 'latest');

      assert.equal(
        call.data,
        encodeFunctionData({
          abi: [{
            type: 'function',
            name: 'custodyOf',
            stateMutability: 'view',
            inputs: [{ name: 'fid', type: 'uint256' }],
            outputs: [{ name: '', type: 'address' }]
          }],
          functionName: 'custodyOf',
          args: [BigInt(FID)]
        })
      );

      return json({
        jsonrpc: '2.0',
        id: request.id,
        result: '0x' + custody.slice(2).padStart(64, '0')
      });
    }

    if (url.pathname ===
        '/v1/onChainIdRegistryEventByAddress') {
      assert.equal(init.method, 'GET');
      assert.equal(
        url.searchParams.get('address'),
        custody
      );

      return json({
        type: 'EVENT_TYPE_ID_REGISTER',
        chainId: 10,
        fid: Number(FID),
        idRegisterEventBody: {
          eventType: 'Register',
          to: custody
        }
      });
    }

    if (url.pathname === '/v1/signersByFid') {
      assert.equal(init.method, 'GET');

      assert.ok(
        String(input).includes(
          (network === 'farcaster'
            ? '&requesterFids[0]='
            : '&requester_fids[0]=') + FID
        )
      );

      assert.equal(url.searchParams.get('fid'), FID);

      nonceReads++;

      return json({
        signers: [],
        gaslessSignerCount: registeredSigner && !removed
          ? 1 : 0,
        gaslessSignerLimit: 1000,

        currentUserNonce:
          options.nonceRace && nonceReads > 2
            ? userNonce + 1
            : userNonce,

        requesterFidNonces: {
          [FID]: requesterNonce
        }
      });
    }

    if (url.pathname === '/v1/signer') {
      assert.equal(init.method, 'GET');
      assert.equal(url.searchParams.get('fid'), FID);

      assert.ok(registeredSigner);

      assert.equal(
        url.searchParams.get('signer'),
        registeredSigner.key
      );

      if (removed) {
        if (url.origin === secondary && removalLag > 0) {
          removalLag--;
          return json({ signer: registeredSigner });
        }

        return absentSigner();
      }

      if (url.origin === secondary) {
        if (splitRegistration) {
          return absentSigner();
        }

        if (addLag > 0) {
          addLag--;
          return absentSigner();
        }
      }

      return json({ signer: registeredSigner });
    }

    if (url.pathname === '/v1/castById') {
      assert.equal(init.method, 'GET');

      const id = castId(
        url.searchParams.get('fid'),
        url.searchParams.get('hash')
      );

      return casts.has(id)
        ? json(casts.get(id))
        : missing('cast');
    }

    if (url.pathname === '/v1/castsByFid') {
      assert.equal(init.method, 'GET');
      assert.equal(url.searchParams.get('fid'), FID);
      assert.equal(url.searchParams.get('pageSize'), '10');
      assert.equal(url.searchParams.get('reverse'), 'true');

      return json({
        messages: removals.slice(-10).reverse()
      });
    }

    if (url.pathname === '/v1/reactionById') {
      assert.equal(init.method, 'GET');
      assert.equal(url.searchParams.get('fid'), FID);

      const kind = url.searchParams.get('reaction_type');

      assert.ok(['Like', 'Recast'].includes(kind));

      const target = castId(
        url.searchParams.get('target_fid'),
        url.searchParams.get('target_hash')
      );

      const record = reactions.get(`${kind}:${target}`);

      if (
        options.splitPublishing &&
        record &&
        url.origin === secondary
      ) {
        return missing('reaction');
      }

      return record
        ? json(record)
        : missing('reaction');
    }

    if (url.pathname === '/v1/linkById') {
      assert.equal(init.method, 'GET');
      assert.equal(url.searchParams.get('fid'), FID);
      assert.equal(url.searchParams.get('link_type'), 'follow');

      const target = url.searchParams.get('target_fid');
      const record = relationships.get(target);

      return record
        ? json(record)
        : missing('link');
    }

    assert.equal(url.pathname, '/v1/submitMessage');
    assert.equal(url.origin, primary);
    assert.equal(init.method, 'POST');

    assert.equal(
      init.headers['Content-Type'],
      'application/octet-stream'
    );

    const envelope = await verifyEnvelope(init.body);
    const { message, publicKey } = envelope;

    const type = message.get(1);
    const timestamp = message.get(3);

    assert.ok(timestamp > 0);

    if (type >= 1 && type <= 6) {
      assert.ok(registeredSigner);
      assert.equal(removed, false);
      assert.equal(publicKey, registeredSigner.key);

      const messageTypes = {
        1: 'MESSAGE_TYPE_CAST_ADD',
        2: 'MESSAGE_TYPE_CAST_REMOVE',
        3: 'MESSAGE_TYPE_REACTION_ADD',
        4: 'MESSAGE_TYPE_REACTION_REMOVE',
        5: 'MESSAGE_TYPE_LINK_ADD',
        6: 'MESSAGE_TYPE_LINK_REMOVE'
      };

      const record = {
        hash: envelope.hash,
        signer: publicKey,
        signature: envelope.signature,
        hashScheme: 'HASH_SCHEME_BLAKE3',
        signatureScheme: 'SIGNATURE_SCHEME_ED25519',
        data: {
          type: messageTypes[type],
          fid: Number(FID),
          timestamp,
          network: MAINNET
        }
      };

      if (type === 1) {
        assert.deepEqual(
          [...message.keys()], [1, 2, 3, 4, 5]
        );

        const body = decodeFields(message.get(5));

        assert.deepEqual(
          [...body.keys()],
          body.has(3) ? [3, 4] : [4]
        );

        const castBody = {
          text: new TextDecoder().decode(body.get(4))
        };

        assert.ok(castBody.text.length > 0);

        if (body.has(3)) {
          const parent = decodeFields(body.get(3));

          assert.deepEqual([...parent.keys()], [1, 2]);

          const parentId = {
            fid: Number(parent.get(1)),
            hash: hex(parent.get(2))
          };

          assert.ok(casts.has(castId(
            parentId.fid, parentId.hash
          )));

          castBody.parentCastId = parentId;
        }

        record.data.castAddBody = castBody;

        casts.set(
          castId(FID, envelope.hash), record
        );
      }

      if (type === 2) {
        assert.deepEqual(
          [...message.keys()], [1, 2, 3, 4, 6]
        );

        const body = decodeFields(message.get(6));

        assert.deepEqual([...body.keys()], [1]);

        const targetHash = hex(body.get(1));

        assert.equal(
          casts.delete(castId(FID, targetHash)),
          true
        );

        record.data.castRemoveBody = {
          targetHash: Buffer.from(
            body.get(1)
          ).toString('base64')
        };

        removals.push(record);
      }

      if (type === 3 || type === 4) {
        assert.deepEqual(
          [...message.keys()], [1, 2, 3, 4, 7]
        );

        const body = decodeFields(message.get(7));

        assert.deepEqual([...body.keys()], [1, 2]);

        const kind = body.get(1);

        assert.ok([1, 2].includes(kind));

        const target = decodeFields(body.get(2));

        assert.deepEqual([...target.keys()], [1, 2]);

        const targetCastId = {
          fid: Number(target.get(1)),
          hash: hex(target.get(2))
        };

        const id = castId(
          targetCastId.fid, targetCastId.hash
        );

        assert.ok(casts.has(id));

        const name = kind === 1 ? 'Like' : 'Recast';
        const key = `${name}:${id}`;

        record.data.reactionBody = {
          type: kind === 1
            ? 'REACTION_TYPE_LIKE'
            : 'REACTION_TYPE_RECAST',
          targetCastId
        };

        if (type === 3) {
          reactions.set(key, record);
        } else {
          assert.equal(reactions.delete(key), true);
        }
      }

      if (type === 5 || type === 6) {
        assert.deepEqual(
          [...message.keys()], [1, 2, 3, 4, 14]
        );

        const body = decodeFields(message.get(14));

        assert.deepEqual([...body.keys()], [1, 3]);

        assert.equal(
          new TextDecoder().decode(body.get(1)),
          'follow'
        );

        const targetFid = String(body.get(3));

        assert.notEqual(targetFid, FID);

        record.data.linkBody = {
          type: 'follow',
          displayTimestamp: null,
          targetFid: Number(targetFid)
        };

        if (type === 5) {
          relationships.set(targetFid, record);
        } else {
          assert.equal(
            relationships.delete(targetFid), true
          );
        }
      }

    } else if (type === 16) {
      assert.equal(registeredSigner, undefined);
      assert.ok(approval);

      assert.deepEqual(
        [...message.keys()], [1, 2, 3, 4, 19]
      );

      const body = decodeFields(message.get(19));

      assert.deepEqual(
        [...body.keys()],
        [1, 2, 3, 4, 5, 6, 7, 9, 10]
      );

      assert.equal(hex(body.get(1)), publicKey);
      assert.equal(publicKey, approvalInput.publicKey);
      assert.equal(body.get(2), 1);

      assert.equal(
        hex(body.get(3)),
        approval.custodySignature.toLowerCase()
      );

      assert.equal(body.get(4), timestamp + 300);
      assert.equal(body.get(4), approval.deadline);
      assert.equal(body.get(5), userNonce + 1);
      assert.equal(body.get(5), approval.nonce);

      assert.equal(
        hex(body.get(6)),
        approval.metadata.toLowerCase()
      );

      assert.equal(body.get(7), 1);

      assert.deepEqual(
        body.get(9),
        Uint8Array.of(1, 2, 3, 4, 5, 6)
      );

      assert.equal(body.get(10), 3600);

      userNonce = body.get(5);

      const now = Math.floor(Date.now() / 1000);

      registeredSigner = {
        fid: Number(FID),
        requestFid: Number(FID),
        key: publicKey,
        source: 'SIGNER_SOURCE_OFFCHAIN',
        keyType: 1,
        nonce: userNonce,
        scopes: [...SCOPES],
        ttl: 3600,
        addedAt: now,
        lastUsedAt: now,
        expiresAt: now + 3600
      };
    } else {
      assert.equal(type, 17);
      assert.ok(registeredSigner);
      assert.equal(removed, false);

      assert.deepEqual(
        [...message.keys()], [1, 2, 3, 4, 20]
      );

      const body = decodeFields(message.get(20));

      assert.deepEqual(
        [...body.keys()], [1, 3, 4, 5]
      );

      assert.equal(publicKey, registeredSigner.key);
      assert.equal(hex(body.get(1)), publicKey);
      assert.equal(body.get(3), 2);
      assert.equal(body.get(4), timestamp + 300);
      assert.equal(body.get(5), requesterNonce + 1);

      requesterNonce = body.get(5);
      removed = true;
    }

    submissions.push({
      type,
      publicKey,
      hash: envelope.hash
    });

    // Simulate the node accepting the message while the
    // client receives an ambiguous HTTP outcome.
    return json(
      {},
      options.unknownSubmission ? 503 : 200
    );
  }

  async function transport(input, init) {
    try {
      return await route(input, init);
    } catch (error) {
      violations.push(error.message);
      throw error;
    }
  }

  const injected = {
      transport,

      async approve(input, approvalSignal) {
        approvals++;

        approvalSignal.throwIfAborted();

        assert.equal(input.fid, FID);
        assert.equal(input.custody, custody);
        assert.equal(input.currentUserNonce, 7);

        if (options.rejectWallet) {
          throw new Error('Synthetic wallet rejection');
        }

        const authorization =
          createReactionAuthorization(input);

        approvalInput = { ...input };

        // Both real EIP-712 signatures are produced
        // and verified using the production verifier.
        approval = await verifyReactionAuthorization(
          input,
          await owner.signTypedData(authorization.request),
          await owner.signTypedData(authorization.keyAdd),
          input.timestamp
        );

        if (options.switchNetworkDuringApproval) {
          currentSession = {
            ...session,
            identity: {
              ...session.identity,
              network: network === 'farcaster'
                ? 'hypersnap'
                : 'farcaster'
            }
          };
        }

        return approval;
      }
  };

  const engine = network === 'farcaster'
    ? createFarcasterRegistration(
        () => currentSession,
        session,
        custody,
        injected
      )
    : createReactionRegistration(
        () => currentSession,
        {
          custody: createReactionCustodyVerifier(transport),
          signers: createReactionSignerApi(transport),
          submission: createReactionSubmission(transport),
          reactions: createReactionStateApi(transport),
          approve: injected.approve
        }
      );

  return {
    engine,
    calls,
    submissions,
    casts,
    reactions,
    relationships,
    removals,

    get approvals() { return approvals; },
    get removed() { return removed; },

    register() {
      return engine.register(signal(), () => {});
    },

    revoke() {
      return engine.revoke(signal());
    },

    disconnect() {
      currentSession = undefined;
    },

    restoreAgreement() {
      splitRegistration = false;
    }
  };
}

async function confirmRevoked(f) {
  const result = await f.revoke();

  assert.equal(result.status, 'absent');
  assert.equal(f.engine.getState().phase, 'closed');
  assert.equal(f.engine.canPublish(), false);
  assert.equal(f.removed, true);

  assert.deepEqual(
    f.submissions.map(s => s.type),
    [16, 17]
  );

  assert.equal(
    f.submissions[0].publicKey,
    f.submissions[1].publicKey
  );

  assert.notEqual(
    f.submissions[0].hash,
    f.submissions[1].hash
  );
}

test('native registration and self-revocation lifecycle',
  async t => {
    const f = await fixture(t);

    assert.equal(f.engine.canPublish(), false);

    const active = await f.register();

    assert.equal(active.phase, 'active');
    assert.equal(f.engine.canPublish(), true);
    assert.equal(f.approvals, 1);

    assert.deepEqual(
      f.submissions.map(s => s.type),
      [16]
    );

    for (const origin of [SNAP, CRACKLE]) {
      assert.equal(
        f.calls.filter(c =>
          c.origin === origin &&
          c.path === '/v1/onChainIdRegistryEventByAddress'
        ).length,
        2
      );

      assert.equal(
        f.calls.filter(c =>
          c.origin === origin &&
          c.path === '/v1/signersByFid'
        ).length,
        2
      );
    }

    assert.equal(
      f.calls.filter(c => c.origin === OP).length,
      4
    );

    await confirmRevoked(f);

    await assert.rejects(
      f.revoke(),
      /No revocable authorization/
    );

    assert.equal(f.submissions.length, 2);
  }
);

test('ambiguous native submissions reconcile without retries',
  async t => {
    const f = await fixture(t, {
      unknownSubmission: true,
      addLag: 1,
      removalLag: 1
    });

    await f.register();

    assert.equal(f.engine.canPublish(), true);

    assert.ok(
      f.calls.filter(c =>
        c.origin === CRACKLE &&
        c.path === '/v1/signer'
      ).length >= 2
    );

    assert.equal(f.submissions.length, 1);

    await confirmRevoked(f);
  }
);

test('nonce race prevents native key registration',
  async t => {
    const f = await fixture(t, {
      nonceRace: true
    });

    await assert.rejects(
      f.register(),
      /Registration nonce changed/
    );

    assert.equal(f.approvals, 1);
    assert.equal(f.submissions.length, 0);
    assert.equal(f.engine.canPublish(), false);
  }
);

test('wallet rejection prevents native dispatch',
  async t => {
    const f = await fixture(t, {
      rejectWallet: true
    });

    await assert.rejects(
      f.register(),
      /Synthetic wallet rejection/
    );

    assert.equal(f.approvals, 1);
    assert.equal(f.submissions.length, 0);
    assert.equal(f.engine.canPublish(), false);
  }
);

test('native revocation survives identity disconnect',
  async t => {
    const f = await fixture(t);

    await f.register();

    f.disconnect();

    assert.equal(f.engine.canPublish(), false);

    await confirmRevoked(f);
  }
);

test('native signer disagreement prevents activation',
  async t => {
    const f = await fixture(t, {
      splitRegistration: true
    });

    await assert.rejects(f.register());

    assert.equal(
      f.engine.getState().phase,
      'uncertain'
    );

    assert.equal(f.engine.canPublish(), false);
    assert.equal(f.submissions.length, 1);

    // A later explicit revocation can recover once
    // both native nodes observe the registered signer.
    f.restoreAgreement();

    await confirmRevoked(f);
  }
);


// Publishing messages require strictly increasing
// Farcaster timestamps. Keep the production clock.
async function nextSecond() {
  await new Promise(resolve =>
    setTimeout(resolve, 1025 - Date.now() % 1000)
  );
}

test('native authorization supports the complete publishing lifecycle',
  async t => {
    const f = await fixture(t);

    await f.register();

    assert.equal(f.engine.canPublish(), true);

    const original = await f.engine.publishOriginalCast(
      'Synthetic original cast', signal()
    );

    assert.equal(original.status, 'confirmed');

    const ownTarget = {
      fid: FID,
      hash: original.messageHash
    };

    assert.equal(
      f.casts.get(`${FID}:${ownTarget.hash}`)
        .data.castAddBody.text,
      'Synthetic original cast'
    );

    await nextSecond();

    const reply = await f.engine.publishReply(
      TARGET, 'Synthetic reply', signal()
    );

    assert.equal(reply.status, 'confirmed');

    const replyBody = f.casts.get(
      `${FID}:${reply.messageHash}`
    ).data.castAddBody;

    assert.equal(replyBody.text, 'Synthetic reply');

    assert.deepEqual(replyBody.parentCastId, {
      fid: Number(TARGET.fid),
      hash: TARGET.hash
    });

    const likeKey =
      `Like:${TARGET.fid}:${TARGET.hash}`;

    const recastKey =
      `Recast:${TARGET.fid}:${TARGET.hash}`;

    await nextSecond();

    await f.engine.setLike(TARGET, true, signal());

    assert.ok(f.reactions.has(likeKey));
    assert.equal(f.reactions.has(recastKey), false);

    const beforeDuplicate = f.submissions.length;

    await f.engine.setLike(TARGET, true, signal());

    assert.equal(
      f.submissions.length, beforeDuplicate
    );

    await nextSecond();

    await f.engine.setLike(TARGET, false, signal());

    assert.equal(f.reactions.has(likeKey), false);

    await nextSecond();

    await f.engine.setRecast(TARGET, true, signal());

    assert.ok(f.reactions.has(recastKey));

    await nextSecond();

    await f.engine.setRecast(TARGET, false, signal());

    assert.equal(f.reactions.size, 0);

    await nextSecond();

    await f.engine.setFollow(
      TARGET.fid, true, signal()
    );

    assert.ok(f.relationships.has(TARGET.fid));

    await nextSecond();

    await f.engine.setFollow(
      TARGET.fid, false, signal()
    );

    assert.equal(f.relationships.size, 0);

    await nextSecond();

    const removal = await f.engine.removeCast(
      ownTarget, signal()
    );

    assert.equal(removal.status, 'confirmed');

    assert.equal(
      f.casts.has(`${FID}:${ownTarget.hash}`),
      false
    );

    assert.equal(f.removals.length, 1);

    assert.equal(
      f.removals[0].hash, removal.messageHash
    );

    assert.equal(f.engine.canPublish(), true);

    const revoked = await f.revoke();

    assert.equal(revoked.status, 'absent');
    assert.equal(f.engine.getState().phase, 'closed');
    assert.equal(f.engine.canPublish(), false);

    assert.deepEqual(
      f.submissions.map(s => s.type),
      [16, 1, 1, 3, 4, 3, 4, 5, 6, 2, 17]
    );

    assert.equal(
      new Set(
        f.submissions.map(s => s.publicKey)
      ).size,
      1
    );

    for (const path of [
      '/v1/castById',
      '/v1/castsByFid',
      '/v1/reactionById',
      '/v1/linkById',
      '/v1/signer'
    ]) {
      for (const origin of [SNAP, CRACKLE]) {
        assert.ok(f.calls.some(c =>
          c.origin === origin &&
          c.path === path &&
          c.method === 'GET'
        ));
      }
    }

    await assert.rejects(
      f.engine.publishOriginalCast(
        'Must not publish after revocation', signal()
      )
    );

    assert.equal(f.submissions.length, 11);
  }
);

test('native publishing disagreement blocks writes and preserves recovery',
  async t => {
    const f = await fixture(t, {
      splitPublishing: true
    });

    await f.register();

    await assert.rejects(
      f.engine.setLike(TARGET, true, signal())
    );

    assert.equal(f.engine.getState().phase, 'uncertain');
    assert.equal(f.engine.canPublish(), false);

    assert.deepEqual(
      f.submissions.map(s => s.type),
      [16, 3]
    );

    await assert.rejects(
      f.engine.publishOriginalCast(
        'Blocked during uncertainty', signal()
      )
    );

    assert.equal(f.submissions.length, 2);

    const revoked = await f.revoke();

    assert.equal(revoked.status, 'absent');
    assert.equal(f.engine.getState().phase, 'closed');

    assert.deepEqual(
      f.submissions.map(s => s.type),
      [16, 3, 17]
    );
  }
);


test('Farcaster and Hypersnap authorization lifecycles remain isolated',
  async t => {
    // Deliberately use the same FID and custody account.
    // Network isolation must not depend on different owners.
    const owner = privateKeyToAccount(generatePrivateKey());

    const farcaster = await fixture(t, {
      network: 'farcaster',
      owner
    });

    const hypersnap = await fixture(t, {
      network: 'hypersnap',
      owner
    });

    await Promise.all([
      farcaster.register(),
      hypersnap.register()
    ]);

    assert.equal(farcaster.engine.canPublish(), true);
    assert.equal(hypersnap.engine.canPublish(), true);

    assert.notEqual(
      farcaster.submissions[0].publicKey,
      hypersnap.submissions[0].publicKey
    );

    // Closing one authorization cannot alter the other.
    await confirmRevoked(farcaster);

    assert.equal(farcaster.engine.canPublish(), false);
    assert.equal(hypersnap.engine.canPublish(), true);

    assert.deepEqual(
      hypersnap.submissions.map(s => s.type),
      [16]
    );

    await assert.rejects(
      farcaster.engine.publishOriginalCast(
        'Revoked Farcaster authorization', signal()
      )
    );

    const published =
      await hypersnap.engine.publishOriginalCast(
        'Independent Hypersnap authorization',
        signal()
      );

    assert.equal(published.status, 'confirmed');

    assert.equal(farcaster.submissions.length, 2);

    await hypersnap.revoke();

    assert.equal(hypersnap.engine.canPublish(), false);
    assert.equal(hypersnap.engine.getState().phase, 'closed');

    assert.deepEqual(
      hypersnap.submissions.map(s => s.type),
      [16, 1, 17]
    );

    for (const [fixture, primary, secondary] of [
      [farcaster, SNAP, CRACKLE],
      [hypersnap, HAATZ, IMGNAI]
    ]) {
      assert.deepEqual(
        new Set(fixture.calls.map(c => c.origin)),
        new Set([primary, secondary, OP])
      );

      const writes = fixture.calls.filter(c =>
        c.path === '/v1/submitMessage'
      );

      assert.equal(
        writes.length, fixture.submissions.length
      );

      assert.ok(writes.every(c =>
        c.origin === primary && c.method === 'POST'
      ));
    }
  }
);

test('network replacement during Farcaster approval prevents dispatch',
  async t => {
    const f = await fixture(t, {
      switchNetworkDuringApproval: true
    });

    await assert.rejects(
      f.register(),
      /Farcaster.*(changed|expired)/
    );

    assert.equal(f.approvals, 1);
    assert.equal(f.engine.canPublish(), false);
    assert.equal(f.submissions.length, 0);

    assert.ok(f.calls.every(c =>
      [SNAP, CRACKLE, OP].includes(c.origin)
    ));
  }
);
