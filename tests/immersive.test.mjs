import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function moduleUrl(path, dependencies = {}) {
  const source = readFileSync(
    new URL(path, import.meta.url), 'utf8'
  );

  let { outputText } = ts.transpileModule(source, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext
    }
  });

  for (const [name, url] of Object.entries(dependencies)) {
    outputText = outputText
      .replaceAll(`'${name}'`, JSON.stringify(url))
      .replaceAll(`"${name}"`, JSON.stringify(url));
  }

  return 'data:text/javascript;base64,' +
    Buffer.from(outputText).toString('base64');
}

const paletteUrl = moduleUrl('../src/audio/palettes.ts');
const driftUrl = moduleUrl('../src/audio/drift.ts');
const musicUrl = moduleUrl('../src/audio/music.ts', {
  './drift': driftUrl
});

const {
  AUDIO_PALETTES,
  resolveAudioPalette
} = await import(paletteUrl);

const {
  collectArrivals,
  reconcileUnread
} = await import(
  moduleUrl('../src/reader/notifications.ts')
);

const audioUrl = moduleUrl('../src/ui/audio.ts', {
  '../audio/palettes': paletteUrl,
  '../audio/music': musicUrl
});

test('eight unique audio palettes', () => {
  assert.equal(AUDIO_PALETTES.length, 8);
  assert.equal(
    new Set(AUDIO_PALETTES.map(p => p.id)).size, 8
  );
});

test('unknown audio palette falls back to Waystone', () => {
  assert.equal(resolveAudioPalette('unknown').id, 'waystone');
});

for (const palette of AUDIO_PALETTES) {
  test(`${palette.id}: complete valid sound definitions`, () => {
    for (const name of [
      'navigate', 'select', 'back', 'enter', 'pause'
    ]) {
      const effect = palette.effects[name];

      assert.ok(effect.notes.length > 0);
      assert.ok(effect.notes.length <= 8);

      for (const frequency of effect.notes) {
        assert.ok(Number.isFinite(frequency));
        assert.ok(frequency > 0 && frequency <= 20000);
      }

      assert.ok([
        'sine', 'triangle', 'square', 'sawtooth'
      ].includes(effect.waveform));

      assert.ok(effect.gain > 0 && effect.gain <= 0.1);
      assert.ok(effect.spacing > 0);
      assert.ok(effect.attack > 0);
      assert.ok(effect.duration > effect.attack);
    }
  });
}

test('audio preferences are independent and persistent', async () => {
  const stored = new Map();

  const previous = Object.getOwnPropertyDescriptor(
    globalThis, 'localStorage'
  );

  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: key => stored.get(key) ?? null,
      setItem: (key, value) => {
        stored.set(key, String(value));
      }
    }
  });

  try {
    const audio = await import(audioUrl + '#initial');

    assert.equal(audio.audioEnabled(), false);
    assert.equal(audio.isMusicEnabled(), false);
    assert.equal(audio.getMusicVolume(), 0.35);
    assert.equal(audio.getEffectsVolume(), 1);

    audio.setAudioEnabled(true);
    assert.equal(audio.isMusicEnabled(), false);

    audio.setMusicEnabled(true);
    audio.setAudioEnabled(false);
    assert.equal(audio.isMusicEnabled(), true);

    audio.setAudioPalette('village');
    audio.setMusicVolume(0.6);
    audio.setEffectsVolume(0.4);

    const restored = await import(audioUrl + '#restored');

    assert.equal(restored.audioEnabled(), false);
    assert.equal(restored.isMusicEnabled(), true);
    assert.equal(restored.getAudioPalette().id, 'village');
    assert.equal(restored.getMusicVolume(), 0.6);
    assert.equal(restored.getEffectsVolume(), 0.4);

    restored.setMusicVolume(2);
    assert.equal(restored.getMusicVolume(), 1);

    restored.setEffectsVolume(-1);
    assert.equal(restored.getEffectsVolume(), 0);

    restored.setMusicVolume(NaN);
    assert.equal(restored.getMusicVolume(), 1);

    restored.setEffectsVolume(Infinity);
    assert.equal(restored.getEffectsVolume(), 0);

    assert.equal(
      restored.setAudioPalette('unknown').id,
      'waystone'
    );
  } finally {
    if (previous) {
      Object.defineProperty(
        globalThis, 'localStorage', previous
      );
    } else {
      delete globalThis.localStorage;
    }
  }
});

const old = { hash: 'old', ts: 100 };
const newer = { hash: 'newer', ts: 200 };
const incoming = { hash: 'incoming', ts: 300 };
const historical = { hash: 'historical', ts: 50 };

const known = new Set(['old', 'newer']);

test('navigation does not manufacture new arrivals', () => {
  assert.deepEqual(collectArrivals(
    [newer, old], known, known, old, true
  ), []);
});

test('initial history loading creates no notifications', () => {
  assert.deepEqual(collectArrivals(
    [incoming, newer, old],
    new Set(['incoming']),
    known,
    old,
    false
  ), []);
});

test('only qualifying live arrivals are counted', () => {
  assert.deepEqual(collectArrivals(
    [incoming, newer, old, historical],
    new Set(['incoming']),
    known,
    old,
    true
  ), ['incoming']);
});

test('historical backfill is excluded', () => {
  assert.deepEqual(collectArrivals(
    [newer, old, historical],
    new Set(),
    known,
    old,
    true
  ), []);
});

test('late older live posts are excluded', () => {
  assert.deepEqual(collectArrivals(
    [newer, old, historical],
    new Set(['historical']),
    known,
    old,
    true
  ), []);
});

test('currently displayed post is not unread', () => {
  assert.deepEqual(collectArrivals(
    [incoming],
    new Set(['incoming']),
    new Set(),
    incoming,
    true
  ), []);
});

test('unread reconciliation deduplicates arrivals', () => {
  const result = reconcileUnread(
    new Set(['incoming']),
    new Set(['incoming', 'old']),
    ['incoming'],
    'old'
  );

  assert.deepEqual([...result], ['incoming']);
});

test('reading an unread post clears its notification', () => {
  assert.equal(reconcileUnread(
    new Set(['incoming']),
    new Set(['incoming', 'old']),
    [],
    'incoming'
  ).size, 0);
});

test('removed posts no longer count as unread', () => {
  assert.equal(reconcileUnread(
    new Set(['incoming']),
    new Set(['old']),
    [],
    'old'
  ).size, 0);
});

test('unchanged notifications retain state identity', () => {
  const previous = new Set(['incoming']);

  assert.equal(reconcileUnread(
    previous,
    new Set(['incoming', 'old']),
    [],
    'old'
  ), previous);
});
