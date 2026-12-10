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

  try {
    localStorage.setItem(STORAGE_KEY, value ? 'on' : 'off');
  } catch {
    // Retain the session preference.
  }
}

export async function unlockAudio() {
  if (!enabled) return;

  try {
    context ??= new AudioContext();

    if (context.state === 'suspended') {
      await context.resume();
    }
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

  return palette;
}

let lastSound = -Infinity;

export function playSound(sound: Sound) {
  if (
    !enabled ||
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
      gain.connect(ctx.destination);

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
