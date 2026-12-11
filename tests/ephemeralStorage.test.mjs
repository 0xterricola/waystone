import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/auth/ephemeralStorage.ts', import.meta.url),
  'utf8'
);

const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.ESNext
  }
});

const { EphemeralStorage } = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

test('storage supports SDK key-value operations', async () => {
  const storage = new EphemeralStorage();

  await storage.setItem('session', { topic: 'test' });

  assert.deepEqual(await storage.getKeys(), ['session']);
  assert.deepEqual(await storage.getItem('session'), {
    topic: 'test'
  });

  assert.deepEqual(await storage.getEntries(), [
    ['session', { topic: 'test' }]
  ]);

  await storage.removeItem('session');

  assert.equal(await storage.getItem('session'), undefined);
});

test('attempt storage instances are isolated', async () => {
  const a = new EphemeralStorage();
  const b = new EphemeralStorage();

  await a.setItem('session', 'attempt-a');
  await b.setItem('session', 'attempt-b');

  a.dispose();

  assert.equal(await a.getItem('session'), undefined);
  assert.equal(await b.getItem('session'), 'attempt-b');
});

test('disposal prevents late SDK writes', async () => {
  const storage = new EphemeralStorage();

  await storage.setItem('session', 'old');

  storage.dispose();

  await storage.setItem('session', 'late-approval');

  assert.deepEqual(await storage.getKeys(), []);
  assert.deepEqual(await storage.getEntries(), []);
  assert.equal(await storage.getItem('session'), undefined);
});

test('storage does not expose mutable internal values', async () => {
  const storage = new EphemeralStorage();
  const value = { topic: 'original' };

  await storage.setItem('session', value);

  value.topic = 'modified';

  const result = await storage.getItem('session');
  result.topic = 'modified-again';

  assert.deepEqual(await storage.getItem('session'), {
    topic: 'original'
  });
});

test('repeated disposal is harmless', async () => {
  const storage = new EphemeralStorage();

  storage.dispose();
  storage.dispose();

  await storage.setItem('session', 'late');

  assert.deepEqual(await storage.getKeys(), []);
});
