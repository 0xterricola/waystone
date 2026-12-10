import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const source = readFileSync(
  new URL('../src/ui/imagePrivacy.ts', import.meta.url),
  'utf8'
).replace(
  "import { useSyncExternalStore } from 'react';",
  "const useSyncExternalStore = () => { throw new Error('Hook unavailable in unit test'); };"
);

const { outputText } = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext
  }
});

const storage = new Map();

globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value)
};

const {
  parseImageMode,
  getImageMode,
  setImageMode,
  canLoadImage
} = await import(
  'data:text/javascript;base64,' +
  Buffer.from(outputText).toString('base64')
);

const image = 'https://example.com/photo.png';

test('default preference preserves automatic loading', () => {
  assert.equal(getImageMode(), 'automatic');
  assert.equal(parseImageMode(null), 'automatic');
});

test('unknown stored preferences are normalized', () => {
  for (const value of [undefined, '', 'invalid', {}, 42]) {
    assert.equal(parseImageMode(value), 'automatic');
  }
});

test('automatic mode permits remote images', () => {
  assert.equal(canLoadImage('automatic', image), true);
});

test('manual mode blocks unapproved images', () => {
  assert.equal(canLoadImage('manual', image), false);
});

test('manual mode permits explicitly approved URL', () => {
  assert.equal(
    canLoadImage('manual', image, image),
    true
  );
});

test('consent cannot authorize a different URL', () => {
  for (const other of [
    image + '?tracking=1',
    'https://example.com/other.png',
    'https://other.example/photo.png'
  ]) {
    assert.equal(
      canLoadImage('manual', other, image),
      false
    );
  }
});

test('privacy preference persists locally', () => {
  setImageMode('manual');

  assert.equal(getImageMode(), 'manual');
  assert.equal(
    storage.get('waystone:image-mode:v1'),
    'manual'
  );

  setImageMode('automatic');

  assert.equal(getImageMode(), 'automatic');
  assert.equal(
    storage.get('waystone:image-mode:v1'),
    'automatic'
  );
});

test('storage failure preserves session preference', () => {
  const original = localStorage.setItem;

  try {
    localStorage.setItem = () => {
      throw new Error('Storage unavailable');
    };

    setImageMode('manual');

    assert.equal(getImageMode(), 'manual');
  } finally {
    localStorage.setItem = original;
    setImageMode('automatic');
  }
});
