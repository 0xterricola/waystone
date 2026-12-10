import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/protocol/castKind.ts', import.meta.url),
  'utf8'
);

const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext
  }
});

const { classifyCast } = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const reference = {
  fid: 42,
  hash: '0x1234'
};

test('classify regular cast', () => {
  assert.deepEqual(
    classifyCast({ embeds: [] }),
    ['cast']
  );
});

test('classify reply cast', () => {
  assert.deepEqual(
    classifyCast({
      parent: reference,
      embeds: []
    }),
    ['reply']
  );
});

test('classify quote cast', () => {
  assert.deepEqual(
    classifyCast({
      embeds: [{ castId: reference }]
    }),
    ['quote']
  );
});

test('classify combined reply and quote', () => {
  assert.deepEqual(
    classifyCast({
      parent: reference,
      embeds: [{ castId: reference }]
    }),
    ['reply', 'quote']
  );
});

test('external media is not a quote', () => {
  assert.deepEqual(
    classifyCast({
      embeds: [{ url: 'https://example.com/image.png' }]
    }),
    ['cast']
  );
});

test('channel parent URL is not a cast reply', () => {
  assert.deepEqual(
    classifyCast({
      parentUrl: 'https://example.com/channel',
      embeds: []
    }),
    ['cast']
  );
});
