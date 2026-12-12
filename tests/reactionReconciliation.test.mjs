import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function compile(name, imports = {}) {
  const source = readFileSync(
    new URL(`../src/auth/${name}.ts`, import.meta.url),
    'utf8'
  );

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

  return 'data:text/javascript;base64,' +
    Buffer.from(outputText).toString('base64');
}

const { createReactionReconciliation } = await import(
  compile('reactionReconciliation', {
    './abortable': compile('abortable')
  })
);

const signal = () => new AbortController().signal;

function fixture() {
  const delays = [];

  const api = createReactionReconciliation(
    async (duration, operationSignal) => {
      operationSignal.throwIfAborted();
      delays.push(duration);
    }
  );

  return { api, delays };
}

test('immediate confirmation requires one read', async () => {
  const { api, delays } = fixture();
  let reads = 0;

  const result = await api.confirm(
    async () => {
      reads++;
      return true;
    },
    value => value === true,
    signal()
  );

  assert.equal(result, true);
  assert.equal(reads, 1);
  assert.deepEqual(delays, []);
});

test('replication lag permits bounded read polling', async () => {
  const { api, delays } = fixture();
  let reads = 0;

  const result = await api.confirm(
    async () => ++reads === 3,
    value => value === true,
    signal()
  );

  assert.equal(result, true);
  assert.equal(reads, 3);
  assert.deepEqual(delays, [2000, 2000]);
});

test('temporary read failures can reconcile', async () => {
  const { api } = fixture();
  let reads = 0;

  const result = await api.confirm(
    async () => {
      if (++reads < 3) {
        throw new Error('Registry unavailable');
      }

      return { confirmed: true };
    },
    value => value.confirmed === true,
    signal()
  );

  assert.equal(result.confirmed, true);
  assert.equal(reads, 3);
});

test('unconfirmed state stops after five reads', async () => {
  const { api, delays } = fixture();
  let reads = 0;

  await assert.rejects(
    api.confirm(
      async () => {
        reads++;
        return false;
      },
      Boolean,
      signal()
    ),
    /Remote state not confirmed/
  );

  assert.equal(reads, 5);
  assert.deepEqual(delays, [
    2000, 2000, 2000, 2000
  ]);
});

test('persistent registry errors remain failures', async () => {
  const { api } = fixture();
  let reads = 0;

  await assert.rejects(
    api.confirm(
      async () => {
        reads++;
        throw new Error('Registry unavailable');
      },
      Boolean,
      signal()
    ),
    /Registry unavailable/
  );

  assert.equal(reads, 5);
});

test('pre-aborted reconciliation performs no reads', async () => {
  const { api } = fixture();
  const controller = new AbortController();
  let reads = 0;

  controller.abort();

  await assert.rejects(
    api.confirm(
      async () => ++reads,
      Boolean,
      controller.signal
    )
  );

  assert.equal(reads, 0);
});

test('abort during a pending read prevents late acceptance', async () => {
  const { api } = fixture();
  const controller = new AbortController();

  let complete;
  let reads = 0;

  const response = new Promise(resolve => {
    complete = resolve;
  });

  const pending = api.confirm(
    async () => {
      reads++;
      return response;
    },
    Boolean,
    controller.signal
  );

  controller.abort();

  await assert.rejects(pending);

  complete(true);

  assert.equal(reads, 1);
});

test('abort during polling delay prevents further reads', async () => {
  const controller = new AbortController();
  let reads = 0;

  const api = createReactionReconciliation(
    async () => controller.abort()
  );

  await assert.rejects(
    api.confirm(
      async () => {
        reads++;
        return false;
      },
      Boolean,
      controller.signal
    )
  );

  assert.equal(reads, 1);
});
