import { MusicEngine } from '../audio/music';
import {
  resolveAudioPalette,
  type Sound,
  type AudioPalette
} from '../audio/palettes';

export type { Sound } from '../audio/palettes';

const STORAGE_KEY = 'waystone:audio:v1';

let context: AudioContext | undefined;
let enabled = false;

try {
  enabled = localStorage.getItem(STORAGE_KEY) === 'on';
} catch {
  // Audio remains disabled.
}

export function audioEnabled(): boolean {
  return enabled;
}

export function setAudioEnabled(value: boolean) {
  enabled = value;

  if (effectsBus) {
    effectsBus.gain.value = enabled ? effectsVolume : 0;
  }

  try {
    localStorage.setItem(STORAGE_KEY, value ? 'on' : 'off');
  } catch {
    // Retain the session preference.
  }
}

export async function unlockAudio() {
  if (!enabled && !musicEnabled) return;

  try {
    const created = !context;
    context ??= new AudioContext();

    if (!effectsBus) {
      effectsBus = context.createGain();
      effectsBus.gain.value = enabled ? effectsVolume : 0;
      effectsBus.connect(context.destination);
    }

    const wasRunning = context.state === 'running';

    if (!wasRunning) await context.resume();

    if (created || !wasRunning) syncMusic();
  } catch {
    // Audio must never interrupt navigation.
  }
}

const PALETTE_KEY = 'waystone:audio-palette:v1';

let palette = resolveAudioPalette('waystone');

try {
  palette = resolveAudioPalette(
    localStorage.getItem(PALETTE_KEY) ?? 'waystone'
  );
} catch {
  // Retain the default palette.
}

export function getAudioPalette(): AudioPalette {
  return palette;
}

export function setAudioPalette(id: string): AudioPalette {
  palette = resolveAudioPalette(id);

  try {
    localStorage.setItem(PALETTE_KEY, palette.id);
  } catch {
    // Retain the session preference.
  }

  syncMusic();
  return palette;
}

const MUSIC_KEY = 'waystone:music:v1';
const MUSIC_VOLUME_KEY = 'waystone:music-volume:v1';

const music = new MusicEngine();

let musicEnabled = false;
let musicVolume = 0.35;

try {
  musicEnabled = localStorage.getItem(MUSIC_KEY) === 'on';

  const stored = localStorage.getItem(MUSIC_VOLUME_KEY);

  if (stored !== null) {
    const value = Number(stored);

    if (Number.isFinite(value)) {
      musicVolume = Math.max(0, Math.min(1, value));
    }
  }
} catch {
  // Retain defaults.
}

export function isMusicEnabled(): boolean {
  return musicEnabled;
}

export function getMusicVolume(): number {
  return musicVolume;
}

export function setMusicVolume(value: number) {
  if (!Number.isFinite(value)) return;

  musicVolume = Math.max(0, Math.min(1, value));

  music.setVolume(musicVolume);

  try {
    localStorage.setItem(
      MUSIC_VOLUME_KEY, String(musicVolume)
    );
  } catch {}
}

const playingVideos = new Set<symbol>();

export function setVideoPlaying(
  token: symbol,
  playing: boolean
) {
  const wasPlaying = playingVideos.size > 0;

  if (playing) {
    playingVideos.add(token);
  } else {
    playingVideos.delete(token);
  }

  if (wasPlaying !== (playingVideos.size > 0)) {
    syncMusic();
  }
}

function syncMusic() {
  try {
    if (
      !musicEnabled ||
      playingVideos.size > 0 ||
      !context ||
      context.state !== 'running' ||
      document.hidden
    ) {
      music.stop();
      return;
    }

    music.start(context, palette.id, musicVolume);
  } catch {
    music.stop();
  }
}

export function setMusicEnabled(value: boolean) {
  musicEnabled = value;

  try {
    localStorage.setItem(MUSIC_KEY, value ? 'on' : 'off');
  } catch {}

  syncMusic();
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', syncMusic);
}

const EFFECTS_VOLUME_KEY = 'waystone:effects-volume:v1';

let effectsVolume = 1;
let effectsBus: GainNode | undefined;

try {
  const stored = localStorage.getItem(EFFECTS_VOLUME_KEY);
  if (stored !== null && Number.isFinite(Number(stored))) {
    effectsVolume = Math.max(0, Math.min(1, Number(stored)));
  }
} catch {}

export function getEffectsVolume(): number {
  return effectsVolume;
}

export function setEffectsVolume(value: number) {
  if (!Number.isFinite(value)) return;

  effectsVolume = Math.max(0, Math.min(1, value));

  if (effectsBus) {
    effectsBus.gain.value = enabled ? effectsVolume : 0;
  }

  try {
    localStorage.setItem(
      EFFECTS_VOLUME_KEY, String(effectsVolume)
    );
  } catch {}
}

let lastSound = -Infinity;

export function playSound(sound: Sound) {
  if (
    !enabled ||
    !effectsBus ||
    !context ||
    context.state !== 'running'
  ) return;

  const ctx = context;
  const now = ctx.currentTime;

  if (now - lastSound < 0.055) return;
  lastSound = now;

  try {
    const effect = palette.effects[sound];

    effect.notes.forEach((frequency, i) => {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();

      const start = now + i * effect.spacing;
      const end = start + effect.duration;

      oscillator.type = effect.waveform;
      oscillator.frequency.value = frequency;

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(
        effect.gain, start + effect.attack
      );
      gain.gain.exponentialRampToValueAtTime(
        0.0001, end
      );

      oscillator.connect(gain);
      gain.connect(effectsBus!);

      oscillator.onended = () => {
        oscillator.disconnect();
        gain.disconnect();
      };

      oscillator.start(start);
      oscillator.stop(end);
    });
  } catch {
    // Fail silently.
  }
}
