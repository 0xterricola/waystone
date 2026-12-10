export type Sound =
  | 'navigate'
  | 'select'
  | 'back'
  | 'enter'
  | 'pause';

export interface SoundEffect {
  notes: readonly number[];
  waveform: OscillatorType;
  spacing: number;
  duration: number;
  attack: number;
  gain: number;
}

export interface AudioPalette {
  id: string;
  name: string;
  description: string;
  effects: Record<Sound, SoundEffect>;
}

function effect(notes: number[]): SoundEffect {
  return {
    notes,
    waveform: 'triangle',
    spacing: 0.065,
    duration: 0.075,
    attack: 0.006,
    gain: 0.035
  };
}

export const WAYSTONE_AUDIO: AudioPalette = {
  id: 'waystone',
  name: 'Waystone',
  description: 'Classic fantasy adventure chimes.',
  effects: {
    navigate: effect([440]),
    select: effect([523.25, 659.25]),
    back: effect([659.25, 392]),
    enter: effect([392, 523.25, 659.25, 783.99]),
    pause: effect([330, 440])
  }
};

export const AUDIO_PALETTES: readonly AudioPalette[] = [
  WAYSTONE_AUDIO
];

export function resolveAudioPalette(id: string): AudioPalette {
  return AUDIO_PALETTES.find(p => p.id === id)
    ?? WAYSTONE_AUDIO;
}
