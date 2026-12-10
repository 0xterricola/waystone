export type Sound =
  | 'navigate'
  | 'select'
  | 'back'
  | 'enter'
  | 'pause';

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

const tones: Record<Sound, number[]> = {
  navigate: [440],
  select: [523.25, 659.25],
  back: [659.25, 392],
  enter: [392, 523.25, 659.25, 783.99],
  pause: [330, 440]
};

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
    tones[sound].forEach((frequency, i) => {
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();

      const start = now + i * 0.065;
      const end = start + 0.075;

      oscillator.type = 'triangle';
      oscillator.frequency.value = frequency;

      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(
        0.035, start + 0.006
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
