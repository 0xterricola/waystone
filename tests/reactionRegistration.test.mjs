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

const {
  createReactionRegistration,
  createBoundReactionRegistration
} = await import(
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
    '../protocol/reactionStateApi':
      unexpected('createReactionStateApi'),
    './walletConnect':
      unexpected('approveReactionKeyWithWalletConnect'),
    '../protocol/keyMessage':
      compile('../src/protocol/keyMessage.ts'),
    '../protocol/signedEnvelope': envelope,
    '../protocol/reactionMessage':
      compile('../src/protocol/reactionMessage.ts'),
    '../protocol/replyMessage':
      compile('../src/protocol/replyMessage.ts'),
    '../protocol/linkMessage':
      compile('../src/protocol/linkMessage.ts')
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
  let reactionReads = 0;
  let reactionSubmission = false;
  let activeLike = options.initialLike ?? { liked: false };
  let submittedReaction;
  let submittedReply;
  let submittedOriginal;
  let submittedRemoval;
  let followReads = 0;
  let submittedFollow;
  const initialFollow = options.initialFollow ??
    { following: false };
  let replyReads = 0;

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

      reactions: {
        async confirmTarget(parent) {
          if (parent.fid === session.identity.fid) {
            assert.equal(
              parent.hash,
              '0x' + 'cd'.repeat(20)
            );

            if (options.onOwnedTarget) {
              options.onOwnedTarget();
            }

            if (options.ownedTargetUnavailable) {
              throw new Error('Owned target unavailable');
            }

            return;
          }

          assert.equal(parent.fid, '4167');
          assert.equal(parent.hash, '0x' + 'ab'.repeat(20));

          if (options.parentUnavailable) {
            throw new Error('Parent unavailable');
          }
        },

        async confirmOriginalCast(expected) {
          assert.deepEqual(expected, submittedOriginal);

          if (options.castUnconfirmed) {
            throw new Error('Cast not confirmed');
          }

          return true;
        },

        async confirmCastRemoval(expected) {
          assert.deepEqual(expected, submittedRemoval);

          if (options.castUnconfirmed) {
            throw new Error('Removal not confirmed');
          }

          return true;
        },

        async confirmReply(expected) {
          replyReads++;

          if (options.replyUnconfirmed) {
            throw new Error('Reply not confirmed');
          }

          assert.deepEqual(expected, submittedReply);

          return true;
        },

        async getReaction(fid, target, kind) {
          assert.equal(kind, 'recast');

          return this.getLike(fid, target);
        },

        async getFollow(fid, target) {
          followReads++;

          assert.equal(fid, session.identity.fid);
          assert.equal(
            target,
            options.expectedFollowTarget ?? '4167'
          );

          options.onFollowRead?.(followReads);

          if (options.followReadFailure) {
            throw new Error('Relationship state unavailable');
          }

          if (submittedFollow &&
              !options.followUnconfirmed) {
            return {
              ...submittedFollow,
              ...options.followConfirmationOverride
            };
          }

          return initialFollow;
        },

        async getLike(fid, target) {
          reactionReads++;

          if (options.reactionReadFailure) {
            throw new Error('Reaction state unavailable');
          }

          assert.equal(fid, session.identity.fid);

          if (options.onReactionRead) {
            options.onReactionRead(reactionReads);
          }

          if (reactionSubmission &&
              submittedReaction !== undefined &&
              !options.reactionUnconfirmed) {
            return submittedReaction;
          }

          return activeLike;
        }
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

          if (options.followSignerFailure && followReads > 0) {
            throw new Error('Follow signer not confirmed');
          }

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

          const envelopeFields = decodeReactionFields(bytes);
          const messageFields = decodeReactionFields(
            envelopeFields.get(1)
          );

          if ([5, 6].includes(messageFields.get(1))) {
            assert.deepEqual(
              [...messageFields.keys()],
              [1, 2, 3, 4, 14]
            );

            assert.equal(
              String(messageFields.get(2)),
              session.identity.fid
            );

            assert.equal(messageFields.get(4), 1);

            const body = decodeReactionFields(
              messageFields.get(14)
            );

            assert.deepEqual([...body.keys()], [1, 3]);

            assert.equal(
              new TextDecoder().decode(body.get(1)),
              'follow'
            );

            assert.equal(
              String(body.get(3)),
              options.expectedFollowTarget ?? '4167'
            );

            const following = messageFields.get(1) === 5;

            submittedFollow = following
              ? {
                  following: true,
                  hash: '0x' + Buffer.from(
                    envelopeFields.get(2)
                  ).toString('hex'),
                  signer: generatedKey.publicKey,
                  timestamp: messageFields.get(3),
                  displayTimestamp: null,
                  signature: Buffer.from(
                    envelopeFields.get(4)
                  ).toString('base64')
                }
              : { following: false };

            options.onFollowSubmit?.(submittedFollow);

            return {
              status: options.followSubmissionStatus ??
                'accepted'
            };
          }

          if (messageFields.get(1) === 1) {
            const body = decodeReactionFields(
              messageFields.get(5)
            );

            if (!body.has(3)) {
              assert.deepEqual([...body.keys()], [4]);

              submittedOriginal = {
                fid: String(messageFields.get(2)),
                hash: '0x' + Buffer.from(
                  envelopeFields.get(2)
                ).toString('hex'),
                signer: generatedKey.publicKey,
                timestamp: messageFields.get(3),
                text: new TextDecoder().decode(body.get(4))
              };

              options.onCastSubmit?.();

              return {
                status: options.castSubmissionStatus ?? 'accepted'
              };
            }

            const parent = decodeReactionFields(body.get(3));

            assert.deepEqual([...body.keys()], [3, 4]);

            submittedReply = {
              fid: String(messageFields.get(2)),
              hash: '0x' + Buffer.from(
                envelopeFields.get(2)
              ).toString('hex'),
              signer: generatedKey.publicKey,
              timestamp: messageFields.get(3),
              parent: {
                fid: String(parent.get(1)),
                hash: '0x' + Buffer.from(
                  parent.get(2)
                ).toString('hex')
              },
              text: new TextDecoder().decode(body.get(4))
            };

            if (options.onReplySubmit) {
              options.onReplySubmit();
            }

            return {
              status: options.replySubmissionStatus ?? 'accepted'
            };
          }

          if (messageFields.get(1) === 2) {
            const body = decodeReactionFields(
              messageFields.get(6)
            );

            assert.deepEqual([...body.keys()], [1]);

            const fid = String(messageFields.get(2));

            submittedRemoval = {
              fid,
              hash: '0x' + Buffer.from(
                envelopeFields.get(2)
              ).toString('hex'),
              signer: generatedKey.publicKey,
              timestamp: messageFields.get(3),
              target: {
                fid,
                hash: '0x' + Buffer.from(
                  body.get(1)
                ).toString('hex')
              }
            };

            options.onCastSubmit?.();

            return {
              status: options.castSubmissionStatus ?? 'accepted'
            };
          }

          if (reactionSubmission) {
            const dataLength = readVarint(bytes, 1);
            const data = bytes.slice(
              dataLength.end,
              dataLength.end + dataLength.value
            );

            const hashLength = readVarint(
              bytes, dataLength.end + dataLength.value + 1
            );

            const hash = '0x' + Buffer.from(
              bytes.slice(
                hashLength.end,
                hashLength.end + hashLength.value
              )
            ).toString('hex');

            assert.equal(data[0], 8);
            assert.ok([3, 4].includes(data[1]));

            const fields = decodeReactionFields(data);
            const body = decodeReactionFields(fields.get(7));

            assert.equal(
              body.get(1),
              options.expectedReactionKind ?? 1
            );

            submittedReaction = data[1] === 3
              ? {
                  liked: true,
                  hash: options.wrongReactionHash
                    ? '0x' + '00'.repeat(20)
                    : hash,
                  signer: generatedKey.publicKey,
                  timestamp:
                    Math.floor(now / 1000) - 1609459200
                }
              : { liked: false };

            return {
              status: options.reactionSubmissionStatus
                ?? 'accepted'
            };
          }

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
    get reactionReads() { return reactionReads; },
    get replyReads() { return replyReads; },
    get submittedReply() { return submittedReply; },
    publishReply(text, signal = new AbortController().signal) {
      return registration.publishReply(
        {
          fid: '4167',
          hash: '0x' + 'ab'.repeat(20)
        },
        text,
        signal
      );
    },
    setRecast(recast, signal = new AbortController().signal) {
      reactionSubmission = true;

      return registration.setRecast(
        {
          fid: '4167',
          hash: '0x' + 'ab'.repeat(20)
        },
        recast,
        signal
      );
    },
    setLike(liked, signal = new AbortController().signal) {
      reactionSubmission = true;

      return registration.setLike(
        {
          fid: '4167',
          hash: '0x' + 'ab'.repeat(20)
        },
        liked,
        signal
      );
    },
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

function readVarint(bytes, offset) {
  let value = 0;
  let multiplier = 1;

  while (offset < bytes.length) {
    const byte = bytes[offset++];

    value += (byte & 127) * multiplier;

    if (!(byte & 128)) {
      return { value, end: offset };
    }

    multiplier *= 128;
  }

  throw new Error('Invalid test envelope');
}

test('like execution confirms exact submitted hash', async () => {
  const f = fixture();

  await f.run();

  const result = await f.setLike(true);

  assert.equal(result.status, 'confirmed');
  assert.equal(result.liked, true);
  assert.equal(result.evidence, 'matching-active-like');
  assert.match(result.messageHash, /^0x[0-9a-f]{40}$/);
  assert.equal(f.submissions, 2);
  assert.equal(f.registration.canPublish(), true);
});

test('unlike execution confirms observed absence', async () => {
  const f = fixture({
    initialLike: {
      liked: true,
      timestamp: Math.floor(NOW / 1000) - 1609459260,
      hash: '0x' + 'cd'.repeat(20),
      signer: '0x' + 'ef'.repeat(32)
    }
  });

  await f.run();

  const result = await f.setLike(false);

  assert.equal(result.status, 'confirmed');
  assert.equal(result.liked, false);
  assert.equal(result.evidence, 'observed-like-absence');
  assert.equal(f.submissions, 2);
});

test('unchanged desired state performs no write', async () => {
  const f = fixture();

  await f.run();

  assert.equal(
    (await f.setLike(false)).status,
    'unchanged'
  );

  assert.equal(f.submissions, 1);
});

test('inactive authorization cannot submit reactions', async () => {
  const f = fixture();

  await assert.rejects(
    f.setLike(true), /authorization inactive/
  );

  assert.equal(f.submissions, 0);
});

test('reaction read failure prevents submission', async () => {
  const f = fixture({ reactionReadFailure: true });

  await f.run();

  await assert.rejects(
    f.setLike(true), /state unavailable/
  );

  assert.equal(f.submissions, 1);
});

test('unknown submission reconciles without retry', async () => {
  const f = fixture({
    reactionSubmissionStatus: 'unknown'
  });

  await f.run();

  assert.equal(
    (await f.setLike(true)).status,
    'confirmed'
  );

  assert.equal(f.submissions, 2);
});

test('different reaction hash cannot confirm submission', async () => {
  const f = fixture({ wrongReactionHash: true });

  await f.run();

  await assert.rejects(
    f.setLike(true), /Remote state not confirmed/
  );

  assert.equal(f.submissions, 2);
  assert.equal(f.registration.canPublish(), false);
  assert.equal(f.registration.getState().phase, 'uncertain');
});

test('unconfirmed reaction blocks further publishing', async () => {
  const f = fixture({ reactionUnconfirmed: true });

  await f.run();

  await assert.rejects(f.setLike(true));

  assert.equal(f.registration.canPublish(), false);
  assert.equal(f.key.disposed, false);
  assert.equal(f.submissions, 2);
});

test('concurrent reaction execution is rejected', async () => {
  const f = fixture();

  await f.run();

  const first = f.setLike(true);

  await assert.rejects(
    f.setLike(true), /already pending/
  );

  await first;

  assert.equal(f.submissions, 2);
});

test('revocation cannot race a pending reaction', async () => {
  const f = fixture();

  await f.run();

  const pending = f.setLike(true);

  await assert.rejects(
    f.revoke(), /still pending/
  );

  await pending;
});

test('same-second timestamp conflict prevents unlike', async () => {
  const f = fixture({
    initialLike: {
      liked: true,
      timestamp: Math.floor(NOW / 1000) - 1609459200,
      hash: '0x' + 'cd'.repeat(20),
      signer: '0x' + 'ef'.repeat(32)
    }
  });

  await f.run();

  await assert.rejects(
    f.setLike(false), /timestamp conflict/
  );

  assert.equal(f.submissions, 1);
});

test('identity disconnect during reaction read blocks write', async () => {
  let f;

  f = fixture({
    onReactionRead: () => f.disconnect()
  });

  await f.run();

  await assert.rejects(
    f.setLike(true), /changed or expired/
  );

  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), false);
});

test('cancellation before reaction dispatch prevents writes', async () => {
  const f = fixture();

  await f.run();

  const pending = f.setLike(true);

  assert.equal(f.registration.cancelReaction(), true);

  await assert.rejects(pending);

  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), true);
  assert.equal(f.registration.cancelReaction(), false);
});

test('cancelled reaction permits subsequent revocation', async () => {
  const f = fixture();

  await f.run();

  const pending = f.registration.setLike(
    {
      fid: '4167',
      hash: '0x' + 'ab'.repeat(20)
    },
    true,
    new AbortController().signal
  );

  f.registration.cancelReaction();

  await assert.rejects(pending);

  const result = await f.revoke();

  assert.equal(result.state.phase, 'closed');
  assert.equal(f.key.disposed, true);
});

test('cancellation after dispatch preserves uncertainty', async () => {
  let f;

  f = fixture({
    onReactionRead: count => {
      if (count === 2) {
        f.registration.cancelReaction();
      }
    }
  });

  await f.run();

  await assert.rejects(f.setLike(true));

  assert.equal(f.submissions, 2);
  assert.equal(f.registration.canPublish(), false);
  assert.equal(f.registration.getState().phase, 'uncertain');
  assert.equal(f.key.disposed, false);
});


function decodeReactionFields(bytes) {
  const fields = new Map();
  let offset = 0;

  while (offset < bytes.length) {
    const tag = readVarint(bytes, offset);
    offset = tag.end;

    const field = Math.floor(tag.value / 8);
    const wire = tag.value % 8;

    const value = readVarint(bytes, offset);
    offset = value.end;

    if (wire === 0) {
      fields.set(field, value.value);
    } else if (wire === 2) {
      const end = offset + value.value;
      assert.ok(end <= bytes.length);
      fields.set(field, bytes.slice(offset, end));
      offset = end;
    } else {
      throw new Error('Unexpected reaction wire type');
    }
  }

  return fields;
}

test('recast confirms exact submitted hash and wire kind', async () => {
  const f = fixture({ expectedReactionKind: 2 });

  await f.run();

  const result = await f.setRecast(true);

  assert.equal(result.status, 'confirmed');
  assert.equal(result.evidence, 'matching-active-recast');
  assert.equal(f.submissions, 2);
  assert.equal(f.registration.canPublish(), true);
});

test('undo recast confirms observed absence', async () => {
  const f = fixture({
    expectedReactionKind: 2,
    initialLike: {
      liked: true,
      timestamp: Math.floor(NOW / 1000) - 1609459260,
      hash: '0x' + 'cd'.repeat(20),
      signer: '0x' + 'ef'.repeat(32)
    }
  });

  await f.run();

  const result = await f.setRecast(false);

  assert.equal(result.status, 'confirmed');
  assert.equal(result.evidence, 'observed-recast-absence');
  assert.equal(f.submissions, 2);
});

test('already absent recast performs no write', async () => {
  const f = fixture({ expectedReactionKind: 2 });

  await f.run();

  assert.equal(
    (await f.setRecast(false)).status,
    'unchanged'
  );

  assert.equal(f.submissions, 1);
});

test('likes and recasts share one operation lock', async () => {
  const f = fixture();

  await f.run();

  const pending = f.setLike(true);

  await assert.rejects(
    f.setRecast(true),
    /already pending/
  );

  await pending;

  assert.equal(f.submissions, 2);
});

test('recast without authorization performs no write', async () => {
  const f = fixture();

  await assert.rejects(
    f.setRecast(true),
    /authorization inactive/
  );

  assert.equal(f.submissions, 0);
});

test('unconfirmed recast blocks all publishing', async () => {
  const f = fixture({
    expectedReactionKind: 2,
    reactionUnconfirmed: true
  });

  await f.run();

  await assert.rejects(f.setRecast(true));

  assert.equal(f.registration.getState().phase, 'uncertain');
  assert.equal(f.registration.canPublish(), false);

  await assert.rejects(
    f.setLike(true),
    /authorization inactive/
  );

  assert.equal(f.submissions, 2);
});

test('recast cancellation before dispatch prevents writes', async () => {
  const f = fixture({ expectedReactionKind: 2 });

  await f.run();

  const pending = f.setRecast(true);

  assert.equal(f.registration.cancelReaction(), true);

  await assert.rejects(pending);

  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), true);
});


test('reply confirms exact signed intent', async () => {
  const f = fixture();

  await f.run();

  const text = 'Waystone reply 👋';

  const result = await f.publishReply(text);

  assert.equal(result.status, 'confirmed');
  assert.equal(
    result.evidence,
    'matching-reply-on-both-nodes'
  );

  assert.equal(result.messageHash, f.submittedReply.hash);
  assert.equal(f.submittedReply.text, text);
  assert.equal(f.submittedReply.fid, '21024');
  assert.equal(f.submittedReply.parent.fid, '4167');
  assert.equal(f.submissions, 2);
  assert.equal(f.replyReads, 1);
  assert.equal(f.registration.canPublish(), true);
});

test('reply requires active authorization', async () => {
  const f = fixture();

  await assert.rejects(
    f.publishReply('hello'),
    /authorization inactive/
  );

  assert.equal(f.submissions, 0);
});

test('invalid reply text performs no write', async () => {
  const f = fixture();

  await f.run();

  for (const text of ['', '   ', 'a'.repeat(321)]) {
    await assert.rejects(f.publishReply(text));
  }

  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), true);
});

test('unavailable parent prevents reply submission', async () => {
  const f = fixture({ parentUnavailable: true });

  await f.run();

  await assert.rejects(
    f.publishReply('hello'),
    /Parent unavailable/
  );

  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), true);
});

test('reply and reactions share the operation lock', async () => {
  const f = fixture();

  await f.run();

  const pending = f.publishReply('hello');

  await assert.rejects(
    f.registration.setLike(
      {
        fid: '4167',
        hash: '0x' + 'ab'.repeat(20)
      },
      true,
      new AbortController().signal
    ),
    /already pending/
  );

  await pending;

  assert.equal(f.submissions, 2);
});

test('revocation cannot race a pending reply', async () => {
  const f = fixture();

  await f.run();

  const pending = f.publishReply('hello');

  await assert.rejects(
    f.revoke(),
    /still pending/
  );

  await pending;

  assert.equal(f.submissions, 2);
});

test('unknown reply submission reconciles without retry', async () => {
  const f = fixture({
    replySubmissionStatus: 'unknown'
  });

  await f.run();

  assert.equal(
    (await f.publishReply('hello')).status,
    'confirmed'
  );

  assert.equal(f.submissions, 2);
});

test('unconfirmed reply blocks further publishing', async () => {
  const f = fixture({ replyUnconfirmed: true });

  await f.run();

  await assert.rejects(f.publishReply('hello'));

  assert.equal(f.submissions, 2);
  assert.equal(f.registration.getState().phase, 'uncertain');

  await assert.rejects(
    f.publishReply('another'),
    /authorization inactive/
  );

  assert.equal(f.submissions, 2);
});

test('rejected reply submission preserves uncertainty', async () => {
  const f = fixture({
    replySubmissionStatus: 'rejected'
  });

  await f.run();

  await assert.rejects(
    f.publishReply('hello'),
    /Reply submission rejected/
  );

  assert.equal(f.submissions, 2);
  assert.equal(f.replyReads, 0);
  assert.equal(f.registration.getState().phase, 'uncertain');
});

test('cancelled reply before dispatch performs no write', async () => {
  const f = fixture();

  await f.run();

  const pending = f.publishReply('hello');

  assert.equal(f.registration.cancelReaction(), true);

  await assert.rejects(pending);

  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), true);
});

test('cancelled reply after dispatch preserves uncertainty', async () => {
  const controller = new AbortController();

  const f = fixture({
    onReplySubmit: () => controller.abort()
  });

  await f.run();

  await assert.rejects(
    f.publishReply('hello', controller.signal)
  );

  assert.equal(f.submissions, 2);
  assert.equal(f.registration.getState().phase, 'uncertain');
});

test('same-second duplicate reply prevents another write', async () => {
  const f = fixture();

  await f.run();
  await f.publishReply('hello');

  await assert.rejects(
    f.publishReply('hello'),
    /timestamp conflict/
  );

  assert.equal(f.submissions, 2);
});

const ownedCast = Object.freeze({
  fid: '21024',
  hash: '0x' + 'cd'.repeat(20)
});

const castSignal = () => new AbortController().signal;

const castOperations = [
  {
    name: 'original cast',
    execute: (f, signal = castSignal()) =>
      f.registration.publishOriginalCast(
        'Waystone original 👋', signal
      ),
    evidence: 'matching-original-cast-on-both-nodes'
  },
  {
    name: 'cast removal',
    execute: (f, signal = castSignal()) =>
      f.registration.removeCast(ownedCast, signal),
    evidence: 'matching-removal-and-absence-on-both-nodes'
  }
];

for (const operation of castOperations) {
  test(`${operation.name} confirms exact signed intent`, async () => {
    const f = fixture();

    await f.run();

    const result = await operation.execute(f);

    assert.equal(result.status, 'confirmed');
    assert.equal(result.evidence, operation.evidence);
    assert.match(result.messageHash, /^0x[0-9a-f]{40}$/);
    assert.equal(f.submissions, 2);
    assert.equal(f.registration.canPublish(), true);

    if (operation.name === 'cast removal') {
      assert.deepEqual(result.target, ownedCast);
    }
  });

  test(`${operation.name} requires active authorization`, async () => {
    const f = fixture();

    await assert.rejects(
      operation.execute(f),
      /authorization inactive/
    );

    assert.equal(f.submissions, 0);
  });

  test(`${operation.name} reconciles unknown submission once`, async () => {
    const f = fixture({
      castSubmissionStatus: 'unknown'
    });

    await f.run();

    assert.equal(
      (await operation.execute(f)).status,
      'confirmed'
    );

    assert.equal(f.submissions, 2);
  });

  test(`${operation.name} uncertainty blocks subsequent publishing`, async () => {
    const f = fixture({ castUnconfirmed: true });

    await f.run();
    await assert.rejects(operation.execute(f));

    assert.equal(f.submissions, 2);
    assert.equal(
      f.registration.getState().phase,
      'uncertain'
    );

    await assert.rejects(
      f.publishReply('another'),
      /authorization inactive/
    );

    assert.equal(f.submissions, 2);
  });

  test(`${operation.name} rejection preserves uncertainty`, async () => {
    const f = fixture({
      castSubmissionStatus: 'rejected'
    });

    await f.run();

    await assert.rejects(
      operation.execute(f),
      /submission rejected/
    );

    assert.equal(f.submissions, 2);
    assert.equal(
      f.registration.getState().phase,
      'uncertain'
    );
  });

  test(`${operation.name} shares the publishing lock`, async () => {
    const f = fixture();

    await f.run();

    const pending = operation.execute(f);

    await assert.rejects(
      f.publishReply('another'),
      /already pending/
    );

    await assert.rejects(
      f.revoke(),
      /still pending/
    );

    await pending;

    assert.equal(f.submissions, 2);
  });

  test(`${operation.name} cancellation before dispatch prevents writes`, async () => {
    const f = fixture();

    await f.run();

    const pending = operation.execute(f);

    assert.equal(
      f.registration.cancelReaction(),
      true
    );

    await assert.rejects(pending);

    assert.equal(f.submissions, 1);
    assert.equal(f.registration.canPublish(), true);
  });

  test(`${operation.name} cancellation after dispatch preserves uncertainty`, async () => {
    const controller = new AbortController();

    const f = fixture({
      onCastSubmit: () => controller.abort()
    });

    await f.run();

    await assert.rejects(
      operation.execute(f, controller.signal)
    );

    assert.equal(f.submissions, 2);
    assert.equal(
      f.registration.getState().phase,
      'uncertain'
    );
  });

  test(`${operation.name} shares the timestamp guard`, async () => {
    const f = fixture();

    await f.run();
    await operation.execute(f);

    await assert.rejects(
      operation.execute(f),
      /timestamp conflict/
    );

    assert.equal(f.submissions, 2);
  });

  test(`${operation.name} pre-aborted request performs no write`, async () => {
    const f = fixture();

    await f.run();

    const controller = new AbortController();
    controller.abort();

    await assert.rejects(
      operation.execute(f, controller.signal)
    );

    assert.equal(f.submissions, 1);
  });
}

test('invalid original cast text performs no write', async () => {
  const f = fixture();

  await f.run();

  for (const text of ['', '   ', 'a'.repeat(321), '\ud800']) {
    await assert.rejects(
      f.registration.publishOriginalCast(
        text, castSignal()
      )
    );
  }

  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), true);
});

test('foreign cast cannot be removed', async () => {
  let targetReads = 0;

  const f = fixture({
    onOwnedTarget: () => targetReads++
  });

  await f.run();

  await assert.rejects(
    f.registration.removeCast({
      ...ownedCast,
      fid: '4167'
    }, castSignal()),
    /Cannot remove another account/
  );

  assert.equal(targetReads, 0);
  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), true);
});

test('unavailable owned cast prevents removal', async () => {
  const f = fixture({
    ownedTargetUnavailable: true
  });

  await f.run();

  await assert.rejects(
    f.registration.removeCast(
      ownedCast, castSignal()
    ),
    /Owned target unavailable/
  );

  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), true);
});

test('removal target is snapshotted before asynchronous reads', async () => {
  const target = { ...ownedCast };

  const f = fixture({
    onOwnedTarget: () => {
      target.hash = '0x' + 'ff'.repeat(20);
      target.fid = '4167';
    }
  });

  await f.run();

  const result = await f.registration.removeCast(
    target, castSignal()
  );

  assert.deepEqual(result.target, ownedCast);
  assert.equal(f.submissions, 2);
});

test('original cast blocks same-second removal', async () => {
  const f = fixture();

  await f.run();

  await f.registration.publishOriginalCast(
    'hello', castSignal()
  );

  await assert.rejects(
    f.registration.removeCast(
      ownedCast, castSignal()
    ),
    /timestamp conflict/
  );

  assert.equal(f.submissions, 2);
});

test('removal blocks same-second reply', async () => {
  const f = fixture();

  await f.run();

  await f.registration.removeCast(
    ownedCast, castSignal()
  );

  await assert.rejects(
    f.publishReply('hello'),
    /timestamp conflict/
  );

  assert.equal(f.submissions, 2);
});


function executeFollow(
  f,
  following,
  signal = new AbortController().signal,
  target = '4167'
) {
  return f.registration.setFollow(
    target, following, signal
  );
}

function existingFollow() {
  return {
    following: true,
    timestamp: Math.floor(NOW / 1000) - 1609459260,
    hash: '0x' + 'cd'.repeat(20),
    signer: '0x' + 'ef'.repeat(32),
    displayTimestamp: null,
    signature: Buffer.alloc(64).toString('base64')
  };
}

test('follow confirms the exact submitted relationship', async () => {
  let submitted;

  const f = fixture({
    onFollowSubmit: value => { submitted = value; }
  });

  await f.run();

  const result = await executeFollow(f, true);

  assert.equal(result.status, 'confirmed');
  assert.equal(result.following, true);
  assert.equal(result.targetFid, '4167');
  assert.equal(result.evidence, 'matching-active-follow');
  assert.equal(result.messageHash, submitted.hash);
  assert.equal(f.submissions, 2);
  assert.equal(f.registration.canPublish(), true);
});

test('unfollow confirms observed relationship absence', async () => {
  const f = fixture({
    initialFollow: existingFollow()
  });

  await f.run();

  const result = await executeFollow(f, false);

  assert.equal(result.status, 'confirmed');
  assert.equal(result.following, false);
  assert.equal(result.evidence, 'observed-follow-absence');
  assert.equal(f.submissions, 2);
});

test('unchanged follow and unfollow states perform no writes', async () => {
  for (const following of [true, false]) {
    const f = fixture({
      initialFollow: following
        ? existingFollow()
        : { following: false }
    });

    await f.run();

    const result = await executeFollow(f, following);

    assert.equal(result.status, 'unchanged');
    assert.equal(result.following, following);
    assert.equal(f.submissions, 1);
  }
});

test('follow requires active publishing authorization', async () => {
  const f = fixture();

  await assert.rejects(
    executeFollow(f, true),
    /authorization inactive/
  );

  assert.equal(f.submissions, 0);
});

test('invalid follow targets and desired states perform no writes', async () => {
  const f = fixture();

  await f.run();

  for (const target of [
    '', '0', '01', '-1', '1e3',
    '18446744073709551616',
    4167, null, undefined
  ]) {
    await assert.rejects(
      f.registration.setFollow(
        target, true, new AbortController().signal
      ),
      /target FID/
    );
  }

  for (const desired of [1, 'true', null, undefined]) {
    await assert.rejects(
      executeFollow(f, desired),
      /desired relationship state/
    );
  }

  assert.equal(f.submissions, 1);
});

test('native Hypersnap follow target is preserved', async () => {
  const target = '4294967354';

  const f = fixture({
    expectedFollowTarget: target
  });

  await f.run();

  const result = await executeFollow(
    f, true, new AbortController().signal, target
  );

  assert.equal(result.targetFid, target);
  assert.equal(f.submissions, 2);
});

test('relationship lookup failure prevents submission', async () => {
  const f = fixture({
    followReadFailure: true
  });

  await f.run();

  await assert.rejects(
    executeFollow(f, true),
    /Relationship state unavailable/
  );

  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), true);
});

test('signer verification failure prevents follow submission', async () => {
  const f = fixture({
    followSignerFailure: true
  });

  await f.run();

  await assert.rejects(
    executeFollow(f, true),
    /Follow signer not confirmed/
  );

  assert.equal(f.submissions, 1);
});

test('unknown follow submission reconciles without resubmission', async () => {
  const f = fixture({
    followSubmissionStatus: 'unknown'
  });

  await f.run();

  const result = await executeFollow(f, true);

  assert.equal(result.status, 'confirmed');
  assert.equal(f.submissions, 2);
});

for (const [field, value] of [
  ['hash', '0x' + 'ff'.repeat(20)],
  ['signer', '0x' + 'ff'.repeat(32)],
  ['timestamp', 1],
  ['displayTimestamp', 1]
]) {
  test(`conflicting follow ${field} preserves uncertainty`, async () => {
    const f = fixture({
      followConfirmationOverride: {
        [field]: value
      }
    });

    await f.run();

    await assert.rejects(executeFollow(f, true));

    assert.equal(f.submissions, 2);
    assert.equal(f.pollingDelays, 4);
    assert.equal(f.registration.canPublish(), false);
    assert.equal(
      f.registration.getState().phase,
      'uncertain'
    );
  });
}

test('unconfirmed unfollow cannot establish absence', async () => {
  const f = fixture({
    initialFollow: existingFollow(),
    followUnconfirmed: true
  });

  await f.run();

  await assert.rejects(executeFollow(f, false));

  assert.equal(f.submissions, 2);
  assert.equal(
    f.registration.getState().phase,
    'uncertain'
  );

  await assert.rejects(
    f.setLike(true),
    /authorization inactive/
  );

  assert.equal(f.submissions, 2);
});

test('rejected follow submission preserves uncertainty', async () => {
  const f = fixture({
    followSubmissionStatus: 'rejected'
  });

  await f.run();

  await assert.rejects(
    executeFollow(f, true),
    /Follow submission rejected/
  );

  assert.equal(f.submissions, 2);
  assert.equal(
    f.registration.getState().phase,
    'uncertain'
  );
});

test('follow shares the lock with casts reactions and revocation', async () => {
  const f = fixture();

  await f.run();

  const pending = executeFollow(f, true);

  await assert.rejects(
    executeFollow(f, false),
    /already pending/
  );

  await assert.rejects(
    f.setLike(true),
    /already pending/
  );

  await assert.rejects(
    f.publishReply('hello'),
    /already pending/
  );

  await assert.rejects(
    f.revoke(),
    /still pending/
  );

  await pending;

  assert.equal(f.submissions, 2);
});

test('pending reaction blocks follow execution', async () => {
  const f = fixture();

  await f.run();

  const pending = f.setLike(true);

  await assert.rejects(
    executeFollow(f, true),
    /already pending/
  );

  await pending;

  assert.equal(f.submissions, 2);
});

test('follow shares the monotonic timestamp guard', async () => {
  const f = fixture();

  await f.run();
  await executeFollow(f, true);

  await assert.rejects(
    f.setLike(true),
    /timestamp conflict/
  );

  await assert.rejects(
    executeFollow(f, false),
    /timestamp conflict/
  );

  assert.equal(f.submissions, 2);

  f.advance(1000);

  const result = await executeFollow(f, false);

  assert.equal(result.status, 'confirmed');
  assert.equal(f.submissions, 3);
});

test('newer existing follow prevents stale removal', async () => {
  const f = fixture({
    initialFollow: {
      ...existingFollow(),
      timestamp: Math.floor(NOW / 1000) - 1609459200
    }
  });

  await f.run();

  await assert.rejects(
    executeFollow(f, false),
    /timestamp conflict/
  );

  assert.equal(f.submissions, 1);
});

test('identity disconnect during relationship lookup blocks submission', async () => {
  let f;

  f = fixture({
    onFollowRead: () => f.disconnect()
  });

  await f.run();

  await assert.rejects(
    executeFollow(f, true),
    /changed or expired/
  );

  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), false);
});

test('pre-aborted follow performs no writes', async () => {
  const f = fixture();
  const controller = new AbortController();

  await f.run();

  controller.abort();

  await assert.rejects(
    executeFollow(f, true, controller.signal)
  );

  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), true);
});

test('follow cancellation before dispatch permits subsequent revocation', async () => {
  const f = fixture();

  await f.run();

  const pending = executeFollow(f, true);

  assert.equal(f.registration.cancelReaction(), true);

  await assert.rejects(pending);

  assert.equal(f.submissions, 1);
  assert.equal(f.registration.canPublish(), true);

  const result = await f.revoke();

  assert.equal(result.state.phase, 'closed');
});

test('follow cancellation after dispatch blocks publishing', async () => {
  const controller = new AbortController();

  const f = fixture({
    onFollowSubmit: () => controller.abort()
  });

  await f.run();

  await assert.rejects(
    executeFollow(f, true, controller.signal)
  );

  assert.equal(f.submissions, 2);
  assert.equal(f.registration.canPublish(), false);
  assert.equal(f.key.disposed, false);
  assert.equal(
    f.registration.getState().phase,
    'uncertain'
  );
});


function boundFixture() {
  let session = {
    identity: { fid: '21024', network: 'farcaster' },
    expiresAt: NOW + 3600_000
  };

  let custody = owner.address;
  let reads = 0;
  let keys = 0;

  const policy = {
    network: 'farcaster',
    validate(candidate, now) {
      if (candidate.expiresAt <= now) {
        throw new Error('Expired session');
      }
    },
    custody: () => custody,
    expiresAt: candidate => candidate.expiresAt
  };

  const dependencies = {
    now: () => NOW,
    custody: {
      async verify() {
        reads++;
        throw new Error('Intentional pre-signing stop');
      }
    },
    async createKey() {
      keys++;
      throw new Error('Unexpected key creation');
    }
  };

  const current = () => session;

  const lifecycle = createBoundReactionRegistration(
    current, policy, dependencies
  );

  return {
    lifecycle, current, policy, dependencies,
    get reads() { return reads; },
    get keys() { return keys; },
    replaceSession(value) { session = value; },
    replaceCustody(value) { custody = value; }
  };
}

const registerBound = lifecycle =>
  lifecycle.register(
    new AbortController().signal,
    () => {}
  );

test('bound engines maintain independent generations', async () => {
  const a = boundFixture();
  const b = boundFixture();

  await assert.rejects(
    registerBound(a.lifecycle),
    /Intentional pre-signing stop/
  );

  assert.equal(a.lifecycle.getState().phase, 'closed');
  assert.equal(a.lifecycle.getState().generation, 1);
  assert.equal(b.lifecycle.getState().phase, 'disabled');
  assert.equal(b.lifecycle.getState().generation, 0);
  assert.equal(a.reads, 1);
  assert.equal(b.reads, 0);
  assert.equal(a.keys, 0);
  assert.equal(b.keys, 0);
});

test('foreign network rejected independently of policy', async () => {
  const f = boundFixture();

  f.replaceSession({
    ...f.current(),
    identity: { fid: '21024', network: 'hypersnap' }
  });

  await assert.rejects(
    registerBound(f.lifecycle),
    /Farcaster identity changed or expired/
  );

  assert.equal(f.reads, 0);
  assert.equal(f.keys, 0);
  assert.equal(f.lifecycle.getState().phase, 'disabled');
});

test('expired bound session cannot register', async () => {
  const f = boundFixture();

  f.replaceSession({
    ...f.current(),
    expiresAt: NOW
  });

  await assert.rejects(registerBound(f.lifecycle));
  assert.equal(f.reads, 0);
  assert.equal(f.keys, 0);
});

test('bound engine snapshots policy and dependencies', async () => {
  const f = boundFixture();

  f.policy.network = 'hypersnap';
  f.policy.validate = () => {
    throw new Error('Replacement policy');
  };

  f.dependencies.custody = {
    async verify() {
      throw new Error('Replacement transport');
    }
  };

  await assert.rejects(
    registerBound(f.lifecycle),
    /Intentional pre-signing stop/
  );

  assert.equal(f.reads, 1);
});

test('session substitution during custody lookup stops registration',
  async () => {
    const f = boundFixture();

    const lifecycle = createBoundReactionRegistration(
      f.current, f.policy, {
        ...f.dependencies,
        custody: {
          async verify() {
            f.replaceSession({ ...f.current() });
          }
        }
      }
    );

    await assert.rejects(
      registerBound(lifecycle),
      /Farcaster identity changed or expired/
    );

    assert.equal(f.keys, 0);
    assert.equal(lifecycle.getState().phase, 'closed');
  }
);

test('custody substitution during lookup stops registration',
  async () => {
    const f = boundFixture();

    const lifecycle = createBoundReactionRegistration(
      f.current, f.policy, {
        ...f.dependencies,
        custody: {
          async verify() {
            f.replaceCustody('0x' + 'ab'.repeat(20));
          }
        }
      }
    );

    await assert.rejects(
      registerBound(lifecycle),
      /Authorization identity or lifetime changed/
    );

    assert.equal(f.keys, 0);
    assert.equal(lifecycle.getState().phase, 'closed');
  }
);
