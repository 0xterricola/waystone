import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import {
  generatePrivateKey,
  privateKeyToAccount
} from 'viem/accounts';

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

  return dataUrl(outputText);
}

function dataUrl(source) {
  return 'data:text/javascript;base64,' +
    Buffer.from(source).toString('base64');
}

const auth = compile(
  '../src/auth/reactionAuthorization.ts',
  { viem: import.meta.resolve('viem') }
);

const posting = compile('../src/auth/postingKey.ts');

const reconciliationUrl = compile(
  '../src/auth/reactionReconciliation.ts',
  {
    './abortable': compile('../src/auth/abortable.ts')
  }
);

const { createReactionReconciliation } =
  await import(reconciliationUrl);

const lifecycle = compile('../src/auth/reactionLifecycle.ts');

const envelope = compile(
  '../src/protocol/signedEnvelope.ts',
  {
    '@noble/hashes/blake3':
      import.meta.resolve('@noble/hashes/blake3')
  }
);

const unexpected = name => dataUrl(
  `export function ${name}() {
    return new Proxy({}, {
      get() {
        throw new Error('Unexpected default dependency');
      }
    });
  }`
);

const { createReactionRegistration } = await import(
  compile('../src/auth/reactionRegistration.ts', {
    './reactionAuthorization': auth,
    './reactionLifecycle': lifecycle,
    './reactionReconciliation': reconciliationUrl,
    './reactionSignerState':
      compile('../src/auth/reactionSignerState.ts'),
    './postingKey': posting,
    './reactionCustody':
      unexpected('createReactionCustodyVerifier'),
    './reactionSignerApi':
      unexpected('createReactionSignerApi'),
    '../protocol/reactionSubmission':
      unexpected('createReactionSubmission'),
    './walletConnect':
      unexpected('approveReactionKeyWithWalletConnect'),
    '../protocol/keyMessage':
      compile('../src/protocol/keyMessage.ts'),
    '../protocol/signedEnvelope': envelope,
    '../protocol/reactionMessage':
      compile('../src/protocol/reactionMessage.ts')
  })
);

const {
  createReactionAuthorization,
  verifyReactionAuthorization
} = await import(auth);

const { createPostingKey } = await import(posting);

const owner = privateKeyToAccount(generatePrivateKey());
const NOW = Date.now();

function fixture(options = {}) {
  let now = NOW;
  let currentSession;
  let generatedKey;
  let nonceReads = 0;
  let submissions = 0;
  let custodyChecks = 0;
  let absenceChecks = 0;
  let remoteRemoved = false;
  let confirmationReads = 0;
  let pollingDelays = 0;
  let removalPending = false;

  const session = {
    identity: { network: 'hypersnap', fid: '21024' },
    proof: {
      network: 'hypersnap',
      fid: '21024',
      address: owner.address,
      expiresAt: NOW + 86400_000
    },
    expiresAt: NOW + 86400_000
  };

  currentSession = session;

  const registration = createReactionRegistration(
    () => currentSession,
    {
      now: () => now,

      reconciliation: createReactionReconciliation(
        async (_, signal) => {
          signal.throwIfAborted();
          pollingDelays++;

          if (options.abortOnPoll) {
            options.abortOnPoll.abort();
          }
        }
      ),

      async createKey() {
        generatedKey = await createPostingKey();
        return generatedKey;
      },

      custody: {
        async verify(fid, address) {
          custodyChecks++;

          if (options.custodyFailure === custodyChecks) {
            throw new Error('Custody changed');
          }

          return {
            fid, custody: address, kind: 'legacy'
          };
        }
      },

      signers: {
        async confirmSignerAbsent() {
          absenceChecks++;

          if (options.absenceFailure) {
            throw new Error('Registry unavailable');
          }

          if (
            removalPending &&
            options.removalLag &&
            absenceChecks >= 2 + options.removalLag
          ) {
            remoteRemoved = true;
          }

          return remoteRemoved;
        },

        async getNonces() {
          nonceReads++;

          return {
            user: options.nonceRace && nonceReads > 1
              ? 8 : 7,
            requester: 0
          };
        },

        async confirmSigner(expected) {
          confirmationReads++;

          if (
            options.confirmationFailure ||
            confirmationReads <=
              (options.registrationLag ?? 0)
          ) {
            throw new Error('Signer not confirmed');
          }

          return {
            ...expected,
            addedAt: Math.floor(now / 1000),
            lastUsedAt: Math.floor(now / 1000),
            expiresAt: Math.floor(now / 1000) + 3600
          };
        }
      },

      submission: {
        async submit(bytes) {
          submissions++;

          if (submissions > 1 &&
              !options.removalUnconfirmed) {
            removalPending = true;

            if (!options.removalLag) {
              remoteRemoved = true;
            }
          }

          assert.ok(bytes instanceof Uint8Array);
          assert.ok(bytes.length > 0);

          return {
            status: options.submissionStatus ?? 'accepted'
          };
        }
      },

      async approve(input) {
        if (options.approvalFailure) {
          throw new Error('Wallet rejected');
        }

        const auth = createReactionAuthorization(input);

        const result = await verifyReactionAuthorization(
          input,
          await owner.signTypedData(auth.request),
          await owner.signTypedData(auth.keyAdd),
          input.timestamp
        );

        if (options.replaceSession) {
          currentSession = { ...session };
        }

        if (options.expireApproval) {
          now += 300_000;
        }

        return result;
      }
    }
  );

  return {
    registration,
    session,
    get key() { return generatedKey; },
    get submissions() { return submissions; },
    get custodyChecks() { return custodyChecks; },
    get absenceChecks() { return absenceChecks; },
    get confirmationReads() { return confirmationReads; },
    get pollingDelays() { return pollingDelays; },
    removeRemotely() { remoteRemoved = true; },
    revoke(signal = new AbortController().signal) {
      return registration.revoke(signal);
    },
    advance(ms) { now += ms; },
    disconnect() { currentSession = undefined; },
    run(signal = new AbortController().signal) {
      return registration.register(signal, () => {});
    }
  };
}

// Prevent long-lived lifecycle timers from keeping
// the offline Node test process alive.
const originalSetTimeout = globalThis.setTimeout;

globalThis.setTimeout = (...args) => {
  const timer = originalSetTimeout(...args);
  timer.unref();
  return timer;
};

test('registration activates only after confirmation', async () => {
  const f = fixture();

  assert.equal(f.registration.canPublish(), false);

  const result = await f.run();

  assert.equal(result.phase, 'active');
  assert.equal(f.registration.canPublish(), true);
  assert.equal(f.submissions, 1);
  assert.equal(f.custodyChecks, 2);
  assert.equal(f.key.disposed, false);
  assert.ok(result.expiresAt <= NOW + 3600_000);
});

test('wallet rejection disposes the pending key', async () => {
  const f = fixture({ approvalFailure: true });

  await assert.rejects(f.run(), /Wallet rejected/);

  assert.equal(f.key.disposed, true);
  assert.equal(f.submissions, 0);
  assert.equal(f.registration.getState().phase, 'closed');
});

test('custody change prevents registration', async () => {
  const f = fixture({ custodyFailure: 2 });

  await assert.rejects(f.run(), /Custody changed/);

  assert.equal(f.key.disposed, true);
  assert.equal(f.submissions, 0);
});

test('nonce race prevents registration', async () => {
  const f = fixture({ nonceRace: true });

  await assert.rejects(f.run(), /nonce changed/);

  assert.equal(f.key.disposed, true);
  assert.equal(f.submissions, 0);
});

test('expired approval prevents submission', async () => {
  const f = fixture({ expireApproval: true });

  await assert.rejects(f.run(), /expired or mismatched/);

  assert.equal(f.submissions, 0);
  assert.equal(f.key.disposed, true);
});

test('identity replacement invalidates approval', async () => {
  const f = fixture({ replaceSession: true });

  await assert.rejects(f.run(), /identity changed/);

  assert.equal(f.submissions, 0);
  assert.equal(f.key.disposed, true);
});

test('unknown submission can activate after exact confirmation', async () => {
  const f = fixture({ submissionStatus: 'unknown' });

  await f.run();

  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), true);
});

test('unconfirmed registration retains key but blocks publishing', async () => {
  const f = fixture({ confirmationFailure: true });

  await assert.rejects(f.run(), /not confirmed/);

  assert.equal(f.registration.getState().phase, 'uncertain');
  assert.equal(f.registration.canPublish(), false);
  assert.equal(f.key.disposed, false);

  await assert.rejects(f.run(), /already pending or active/);

  assert.equal(f.submissions, 1);
});

test('rejected submission does not activate publishing', async () => {
  const f = fixture({ submissionStatus: 'rejected' });

  await assert.rejects(f.run(), /submission rejected/);

  assert.equal(f.registration.getState().phase, 'uncertain');
  assert.equal(f.registration.canPublish(), false);
  assert.equal(f.submissions, 1);
});

test('absolute expiry disables publishing', async () => {
  const f = fixture();

  await f.run();
  f.advance(3600_000);

  assert.equal(f.registration.canPublish(), false);
  assert.equal(f.registration.getState().phase, 'uncertain');
});

test('identity disconnect disables publishing', async () => {
  const f = fixture();

  await f.run();
  f.disconnect();

  assert.equal(f.registration.canPublish(), false);
  assert.equal(f.registration.getState().phase, 'uncertain');
});

test('concurrent registration is rejected', async () => {
  const f = fixture();

  const first = f.run();

  await assert.rejects(f.run(), /already pending or active/);
  await first;

  assert.equal(f.submissions, 1);
});

test('pre-aborted registration has no side effects', async () => {
  const f = fixture();
  const controller = new AbortController();

  controller.abort();

  await assert.rejects(f.run(controller.signal));

  assert.equal(f.submissions, 0);
  assert.equal(f.key, undefined);
  assert.equal(f.registration.getState().phase, 'disabled');
});

test('confirmed self-revocation disposes the key', async () => {
  const f = fixture();

  await f.run();

  const result = await f.revoke();

  assert.equal(result.status, 'absent');
  assert.equal(result.state.phase, 'closed');
  assert.equal(f.registration.canPublish(), false);
  assert.equal(f.key.disposed, true);
  assert.equal(f.submissions, 2);
  assert.equal(f.absenceChecks, 2);
});

test('publishing stops immediately during revocation', async () => {
  const f = fixture();

  await f.run();

  const pending = f.revoke();

  assert.equal(f.registration.canPublish(), false);
  assert.equal(f.registration.getState().phase, 'revoking');

  await pending;
});

test('already absent confirmed signer needs no submission', async () => {
  const f = fixture();

  await f.run();

  f.removeRemotely();

  await f.revoke();

  assert.equal(f.submissions, 1);
  assert.equal(f.key.disposed, true);
});

test('unconfirmed removal retains recovery key', async () => {
  const f = fixture({ removalUnconfirmed: true });

  await f.run();

  await assert.rejects(
    f.revoke(), /Remote state not confirmed/
  );

  assert.equal(f.registration.getState().phase, 'uncertain');
  assert.equal(f.registration.canPublish(), false);
  assert.equal(f.key.disposed, false);

  await assert.rejects(f.run(), /already pending or active/);
});

test('registry failure does not establish remote removal', async () => {
  const f = fixture({ absenceFailure: true });

  await f.run();

  await assert.rejects(f.revoke(), /Registry unavailable/);

  assert.equal(f.registration.getState().phase, 'uncertain');
  assert.equal(f.registration.canPublish(), false);
  assert.equal(f.submissions, 1);
});

test('revocation works after identity disconnect', async () => {
  const f = fixture();

  await f.run();
  f.disconnect();

  const result = await f.revoke();

  assert.equal(result.state.phase, 'closed');
  assert.equal(f.key.disposed, true);
});

test('unconfirmed registration cannot be closed by absence alone', async () => {
  const f = fixture({ confirmationFailure: true });

  await assert.rejects(f.run(), /not confirmed/);

  f.removeRemotely();

  await assert.rejects(f.revoke(), /not confirmed/);

  assert.equal(f.registration.getState().phase, 'uncertain');
  assert.equal(f.absenceChecks, 0);
  assert.equal(f.key.disposed, false);
});

test('concurrent revocation is rejected', async () => {
  const f = fixture();

  await f.run();

  const first = f.revoke();

  await assert.rejects(
    f.revoke(), /No revocable authorization/
  );

  await first;

  assert.equal(f.submissions, 2);
});

test('revocation without registration performs no writes', async () => {
  const f = fixture();

  await assert.rejects(
    f.revoke(), /No revocable authorization/
  );

  assert.equal(f.submissions, 0);
});

test('expired recovery window cannot sign removal', async () => {
  const f = fixture();

  await f.run();
  f.advance(4200_000);

  await assert.rejects(
    f.revoke(), /recovery window expired/
  );

  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), false);
});

test('registration reconciles lag without resubmission', async () => {
  const f = fixture({ registrationLag: 2 });

  await f.run();

  assert.equal(f.confirmationReads, 3);
  assert.equal(f.pollingDelays, 2);
  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), true);
});

test('registration polling exhaustion remains uncertain', async () => {
  const f = fixture({ confirmationFailure: true });

  await assert.rejects(f.run(), /not confirmed/);

  assert.equal(f.confirmationReads, 5);
  assert.equal(f.pollingDelays, 4);
  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), false);
  assert.equal(f.registration.getState().phase, 'uncertain');
});

test('revocation reconciles lag without resubmission', async () => {
  const f = fixture({ removalLag: 2 });

  await f.run();
  await f.revoke();

  assert.equal(f.absenceChecks, 4);
  assert.equal(f.pollingDelays, 2);
  assert.equal(f.submissions, 2);
  assert.equal(f.key.disposed, true);
});

test('revocation polling exhaustion preserves recovery key', async () => {
  const f = fixture({ removalUnconfirmed: true });

  await f.run();

  await assert.rejects(
    f.revoke(), /Remote state not confirmed/
  );

  assert.equal(f.absenceChecks, 6);
  assert.equal(f.pollingDelays, 4);
  assert.equal(f.submissions, 2);
  assert.equal(f.key.disposed, false);
  assert.equal(f.registration.getState().phase, 'uncertain');
});

test('cancellation during registration polling blocks activation', async () => {
  const controller = new AbortController();

  const f = fixture({
    registrationLag: 2,
    abortOnPoll: controller
  });

  await assert.rejects(
    f.run(controller.signal)
  );

  assert.equal(f.confirmationReads, 1);
  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), false);
  assert.equal(f.registration.getState().phase, 'uncertain');
});

test('cancellation during removal polling preserves uncertainty', async () => {
  const controller = new AbortController();

  const f = fixture({
    removalLag: 2,
    abortOnPoll: controller
  });

  await f.run();

  await assert.rejects(
    f.revoke(controller.signal)
  );

  assert.equal(f.submissions, 2);
  assert.equal(f.absenceChecks, 2);
  assert.equal(f.key.disposed, false);
  assert.equal(f.registration.getState().phase, 'uncertain');
});
