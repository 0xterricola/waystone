import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/auth/abortable.ts', import.meta.url),
  'utf8'
);

const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext
  }
});

const { abortable } = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

test('successful operation resolves normally', async () => {
  const controller = new AbortController();

  assert.equal(
    await abortable(
      Promise.resolve('approved'),
      controller.signal
    ),
    'approved'
  );
});

test('operation failure propagates', async () => {
  const controller = new AbortController();

  await assert.rejects(
    abortable(
      Promise.reject(new Error('SDK failure')),
      controller.signal
    ),
    /SDK failure/
  );
});

test('pending operation rejects immediately on cancellation',
  { timeout: 1000 }, async () => {
    const controller = new AbortController();

    const result = abortable(
      new Promise(() => {}),
      controller.signal
    );

    controller.abort();

    await assert.rejects(result, {
      name: 'AbortError'
    });
});

test('late approval cannot resolve a canceled operation', async () => {
  const controller = new AbortController();

  let approve;

  const operation = new Promise(resolve => {
    approve = resolve;
  });

  const result = abortable(operation, controller.signal);

  controller.abort();

  await assert.rejects(result, {
    name: 'AbortError'
  });

  approve('late approval');

  await operation;

  await assert.rejects(result, {
    name: 'AbortError'
  });
});

test('late SDK rejection is safely consumed', async () => {
  const controller = new AbortController();

  let fail;

  const operation = new Promise((_, reject) => {
    fail = reject;
  });

  const result = abortable(operation, controller.signal);

  controller.abort();

  await assert.rejects(result, {
    name: 'AbortError'
  });

  fail(new Error('late SDK failure'));

  await new Promise(resolve => setImmediate(resolve));
});

test('already canceled signal rejects immediately', async () => {
  const controller = new AbortController();

  controller.abort();

  await assert.rejects(
    abortable(
      Promise.resolve('approved'),
      controller.signal
    ),
    { name: 'AbortError' }
  );
});
