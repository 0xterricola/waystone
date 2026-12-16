import { test } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const compiled = await build({
  stdin: {
    contents: `
      export * from './src/world/credential.ts';
      export * from './src/world/locationStatement.ts';
      export * from './src/world/locationFrame.ts';
      export * from './src/world/destination.ts';
      export * from './src/auth/identity.ts';

      export {
        encodeTavernCredential
      } from './src/tavern/credential.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts'
  },
  bundle: true,
  platform: 'browser',
  format: 'esm',
  write: false,
  logLevel: 'silent'
});

const {
  createSessionKey,
  encodeWorldCredential,
  encodeTavernCredential,
  verifyWorldCredential,
  signWorldLocation,
  encodeWorldLocationFrame,
  verifyWorldLocationFrame,
  isAuthenticatedWorldLocation,
  isVerifiedWorldCredential,
  atlasDestination,
  personalDestination
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(compiled.outputFiles[0].text)
    .toString('base64')
);

const now = 1800000000000;
const clock = () => now;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Synthetic ownership verification.
const ownership = async credential => credential;

async function fixture() {
  const key = await createSessionKey();

  const credential = {
    network: 'hypersnap',
    fid: '21024',
    publicKey: key.publicKey,
    joinId: key.challenge,
    issuedAt: now,
    expiresAt: now + 180000,
    proof: '0x' + 'ab'.repeat(20),
    signature: '0x' + 'cd'.repeat(65)
  };

  const credentialBytes = encodeWorldCredential(
    credential,
    now
  );

  const signal = new AbortController().signal;

  const verified = await verifyWorldCredential(
    credentialBytes,
    ownership,
    signal,
    clock
  );

  const statement = {
    network: credential.network,
    fid: credential.fid,
    publicKey: credential.publicKey,
    joinId: credential.joinId,
    credentialDigest: verified.credentialDigest,
    sequence: 0,
    issuedAt: now,
    expiresAt: now + 60000,
    state: {
      kind: 'occupancy',
      destination: atlasDestination()
    }
  };

  async function frame(changes = {}) {
    const statementBytes = await signWorldLocation(
      {...statement, ...changes},
      key.privateKey,
      now
    );

    return encodeWorldLocationFrame(
      credentialBytes,
      statementBytes,
      now
    );
  }

  return {
    key,
    credential,
    credentialBytes,
    statement,
    signal,
    frame
  };
}

test('World envelope authenticates exact credential and statement',
  async () => {
    const f = await fixture();

    const result = await verifyWorldLocationFrame(
      await f.frame(),
      ownership,
      f.signal,
      clock
    );

    assert.deepEqual(result.statement, f.statement);
    assert.equal(
      isVerifiedWorldCredential(result.credential),
      true
    );
    assert.equal(
      isAuthenticatedWorldLocation(result),
      true
    );
    assert.equal(Object.isFrozen(result), true);
    assert.equal('proof' in result.credential, false);
    assert.equal(
      isAuthenticatedWorldLocation({...result}),
      false
    );
  }
);

test('World envelope authenticates destination transitions',
  async () => {
    const f = await fixture();

    const destination = personalDestination({
      network: 'farcaster',
      fid: '42'
    });

    const result = await verifyWorldLocationFrame(
      await f.frame({
        sequence: 1,
        state: {
          kind: 'occupancy',
          destination
        }
      }),
      ownership,
      f.signal,
      clock
    );

    assert.equal(result.statement.sequence, 1);
    assert.deepEqual(
      result.statement.state.destination,
      destination
    );
  }
);

test('World envelope authenticates signed departures',
  async () => {
    const f = await fixture();

    const result = await verifyWorldLocationFrame(
      await f.frame({
        sequence: 1,
        state: {
          kind: 'leave',
          destination: null
        }
      }),
      ownership,
      f.signal,
      clock
    );

    assert.equal(
      result.statement.state.kind,
      'leave'
    );
  }
);

test('Invalid signatures are rejected before ownership lookup',
  async () => {
    const f = await fixture();

    const wire = JSON.parse(
      decoder.decode(await f.frame())
    );

    wire[3][9] = 10;

    let lookups = 0;

    await assert.rejects(() =>
      verifyWorldLocationFrame(
        encoder.encode(JSON.stringify(wire)),
        async c => {
          lookups++;
          return c;
        },
        f.signal,
        clock
      )
    );

    assert.equal(lookups, 0);
  }
);

test('Signed foreign bindings fail before ownership lookup',
  async () => {
    const f = await fixture();

    for (const changes of [
      {network: 'farcaster'},
      {fid: '42'},
      {joinId: '12'.repeat(32)},
      {credentialDigest: 'ab'.repeat(32)},
      {issuedAt: now - 1, expiresAt: now + 59999}
    ]) {
      let lookups = 0;

      const payload = await f.frame(changes);

      await assert.rejects(() =>
        verifyWorldLocationFrame(
          payload,
          async c => {
            lookups++;
            return c;
          },
          f.signal,
          clock
        )
      );

      assert.equal(lookups, 0);
    }
  }
);

test('Tavern credential cannot authenticate a World frame',
  async () => {
    const f = await fixture();

    const wire = JSON.parse(
      decoder.decode(await f.frame())
    );

    wire[2] = JSON.parse(
      decoder.decode(
        encodeTavernCredential(f.credential, now)
      )
    );

    let lookups = 0;

    await assert.rejects(() =>
      verifyWorldLocationFrame(
        encoder.encode(JSON.stringify(wire)),
        async c => {
          lookups++;
          return c;
        },
        f.signal,
        clock
      )
    );

    assert.equal(lookups, 0);
  }
);

test('Modified ownership proof changes credential digest',
  async () => {
    const f = await fixture();

    const wire = JSON.parse(
      decoder.decode(await f.frame())
    );

    wire[2][11] = '0x' + 'ef'.repeat(65);

    let lookups = 0;

    await assert.rejects(() =>
      verifyWorldLocationFrame(
        encoder.encode(JSON.stringify(wire)),
        async c => {
          lookups++;
          return c;
        },
        f.signal,
        clock
      )
    );

    assert.equal(lookups, 0);
  }
);

test('World frame rejects expiration during ownership verification',
  async () => {
    const f = await fixture();
    let time = now;

    const payload = await f.frame();

    await assert.rejects(() =>
      verifyWorldLocationFrame(
        payload,
        async c => {
          time = now + 60000;
          return c;
        },
        f.signal,
        () => time
      )
    );
  }
);

test('World frame rejects cancellation during ownership verification',
  async () => {
    const f = await fixture();
    const controller = new AbortController();

    const payload = await f.frame();

    await assert.rejects(() =>
      verifyWorldLocationFrame(
        payload,
        async c => {
          controller.abort();
          return c;
        },
        controller.signal,
        clock
      )
    );
  }
);

test('World frame snapshots mutable transport bytes',
  async () => {
    const f = await fixture();

    const payload = await f.frame();

    const pending = verifyWorldLocationFrame(
      payload,
      ownership,
      f.signal,
      clock
    );

    payload.fill(0);

    const result = await pending;

    assert.deepEqual(result.statement, f.statement);
  }
);

test('World frame rejects malformed and noncanonical encoding',
  async () => {
    const f = await fixture();

    const text = decoder.decode(
      await f.frame()
    );

    const wire = JSON.parse(text);

    for (const altered of [
      ' ' + text,
      text + '\n',
      '\ufeff' + text,
      JSON.stringify([...wire, null]),
      JSON.stringify(['foreign', ...wire.slice(1)]),
      JSON.stringify([wire[0], 2, ...wire.slice(2)]),
      'x'.repeat(16385)
    ]) {
      await assert.rejects(() =>
        verifyWorldLocationFrame(
          encoder.encode(altered),
          ownership,
          f.signal,
          clock
        )
      );
    }
  }
);

test('World frame requires successful ownership verification',
  async () => {
    const f = await fixture();

    const payload = await f.frame();

    await assert.rejects(() =>
      verifyWorldLocationFrame(
        payload,
        async () => {
          throw new Error('Ownership rejected');
        },
        f.signal,
        clock
      )
    );
  }
);
