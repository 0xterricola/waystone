import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function moduleUrl(source) {
  return 'data:text/javascript;base64,' +
    Buffer.from(source).toString('base64');
}

function compile(source, imports = {}) {
  let { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext
    }
  });

  for (const [name, url] of Object.entries(imports)) {
    outputText = outputText.replaceAll(
      "'" + name + "'", JSON.stringify(url)
    ).replaceAll(
      '"' + name + '"', JSON.stringify(url)
    );
  }

  return moduleUrl(outputText);
}

function source(path) {
  return readFileSync(
    new URL(path, import.meta.url), 'utf8'
  );
}

// Exercise the real session binding and factory.
// Dependency doubles expose exact wiring without signing,
// wallet interaction, RPC dispatch or network access.

const doubles = moduleUrl(`
  export function createPostingKey() {
    throw new Error('Unexpected key generation');
  }

  export function createFarcasterCustodyVerifier(transport) {
    return Object.freeze({ kind: 'custody', transport });
  }

  export function createFarcasterSignerApi(transport) {
    return Object.freeze({ kind: 'signers', transport });
  }

  export function createFarcasterSubmission(transport) {
    return Object.freeze({ kind: 'submission', transport });
  }

  export function createFarcasterStateApi(transport) {
    return Object.freeze({ kind: 'reactions', transport });
  }

  export function createReactionReconciliation() {
    return Object.freeze({ kind: 'reconciliation' });
  }

  export function createBoundReactionRegistration(
    currentSession, policy, dependencies
  ) {
    return Object.freeze({
      currentSession, policy, dependencies
    });
  }
`);

const binding = compile(source(
  '../src/auth/farcasterPublishingSession.ts'
));

const factorySource = source(
  '../src/auth/farcasterRegistration.ts'
);

const keyImport = factorySource.match(
  /import \{ createPostingKey \} from '([^']+)'/
);

assert.ok(keyImport);

const { createFarcasterRegistration } = await import(
  compile(factorySource, {
    './reactionRegistration': doubles,
    './farcasterPublishingSession': binding,
    './reactionCustody': doubles,
    './reactionSignerApi': doubles,
    '../protocol/reactionSubmission': doubles,
    '../protocol/reactionStateApi': doubles,
    './reactionReconciliation': doubles,
    [keyImport[1]]: doubles
  })
);

const CUSTODY = '0x' + 'ab'.repeat(20);

function session(fid = '21024') {
  const publicKey = '04' + 'ab'.repeat(64);
  const challenge = 'cd'.repeat(32);

  return {
    identity: {
      network: 'farcaster',
      fid
    },
    expiresAt: Date.now() + 3600000,
    key: {
      publicKey,
      challenge
    },
    proof: {
      network: 'farcaster',
      version: 1,
      publicKey,
      challenge,
      message: 'synthetic offline proof',
      signature: '0x' + 'ab'.repeat(65)
    }
  };
}

const transport = async () => {
  throw new Error('Unexpected network request');
};

const approve = async () => {
  throw new Error('Unexpected wallet approval');
};

const options = () => ({ transport, approve });

test('Farcaster factory binds every network dependency',
  () => {
    const active = session();

    const engine = createFarcasterRegistration(
      () => active, active, CUSTODY, options()
    );

    assert.equal(engine.policy.network, 'farcaster');
    assert.equal(engine.currentSession(), active);

    assert.equal(
      engine.policy.custody(active),
      CUSTODY
    );

    assert.ok(Object.isFrozen(engine.dependencies));

    for (const name of [
      'custody', 'signers', 'submission', 'reactions'
    ]) {
      assert.equal(
        engine.dependencies[name].kind, name
      );

      assert.equal(
        engine.dependencies[name].transport, transport
      );
    }

    assert.equal(engine.dependencies.approve, approve);

    assert.equal(
      typeof engine.dependencies.createKey, 'function'
    );

    assert.equal(
      engine.dependencies.reconciliation.kind,
      'reconciliation'
    );
  }
);

test('Farcaster factory has no implicit live dependencies',
  () => {
    const active = session();

    for (const invalid of [
      undefined,
      {},
      { transport },
      { approve },
      { transport: null, approve },
      { transport, approve: null }
    ]) {
      assert.throws(
        () => createFarcasterRegistration(
          () => active, active, CUSTODY, invalid
        ),
        /Explicit Farcaster transport and approval/
      );
    }
  }
);

test('Farcaster factory rejects foreign and stale sessions',
  () => {
    const active = session();
    const foreign = session();
    foreign.identity.network = 'hypersnap';

    assert.throws(() =>
      createFarcasterRegistration(
        () => foreign, foreign, CUSTODY, options()
      )
    );

    assert.throws(() =>
      createFarcasterRegistration(
        () => session(), active, CUSTODY, options()
      )
    );

    active.expiresAt = Date.now() - 1;

    assert.throws(() =>
      createFarcasterRegistration(
        () => active, active, CUSTODY, options()
      ),
      /expired/
    );
  }
);

test('Farcaster factory snapshots injected dependencies',
  () => {
    const active = session();
    const supplied = options();

    const engine = createFarcasterRegistration(
      () => active, active, CUSTODY, supplied
    );

    supplied.transport = async () => {};
    supplied.approve = async () => {};

    assert.equal(engine.dependencies.approve, approve);

    for (const name of [
      'custody', 'signers', 'submission', 'reactions'
    ]) {
      assert.equal(
        engine.dependencies[name].transport, transport
      );
    }
  }
);

test('Farcaster instances retain independent session bindings',
  () => {
    const first = session('21024');
    const second = session('4167');

    let current = first;

    const left = createFarcasterRegistration(
      () => current, first, CUSTODY, options()
    );

    const right = createFarcasterRegistration(
      () => second,
      second,
      '0x' + '12'.repeat(20),
      options()
    );

    current = second;

    assert.equal(left.currentSession(), undefined);
    assert.equal(right.currentSession(), second);

    assert.throws(
      () => left.policy.validate(first, Date.now())
    );

    right.policy.validate(second, Date.now());

    assert.notEqual(
      left.dependencies, right.dependencies
    );

    assert.notEqual(
      left.dependencies.signers,
      right.dependencies.signers
    );
  }
);
