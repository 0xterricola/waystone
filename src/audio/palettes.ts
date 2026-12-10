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

function palette(
  id: string,
  name: string,
  description: string,
  voice: Omit<SoundEffect, 'notes'>,
  notes: Record<Sound, number[]>
): AudioPalette {
  const make = (sound: Sound): SoundEffect => ({
    ...voice,
    notes: notes[sound]
  });

  return {
    id,
    name,
    description,
    effects: {
      navigate: make('navigate'),
      select: make('select'),
      back: make('back'),
      enter: make('enter'),
      pause: make('pause')
    }
  };
}

export const AUDIO_PALETTES: readonly AudioPalette[] = [
  WAYSTONE_AUDIO,

  palette(
    'village',
    'Village',
    'Gentle wooden keys and cozy village chimes.',
    {
      waveform: 'sine',
      spacing: 0.085,
      duration: 0.19,
      attack: 0.004,
      gain: 0.05
    },
    {
      navigate: [587.33],
      select: [587.33, 880],
      back: [659.25, 440],
      enter: [392, 493.88, 587.33, 739.99],
      pause: [440, 554.37]
    }
  ),

  palette(
    'pocket',
    'Pocket',
    'Bright handheld-console bleeps.',
    {
      waveform: 'square',
      spacing: 0.055,
      duration: 0.06,
      attack: 0.003,
      gain: 0.012
    },
    {
      navigate: [880],
      select: [659.25, 987.77],
      back: [523.25, 261.63],
      enter: [523.25, 659.25, 783.99, 1046.5],
      pause: [392, 523.25]
    }
  ),

  palette(
    'adventure',
    'Adventure',
    'Magical bells and exploration fanfares.',
    {
      waveform: 'triangle',
      spacing: 0.11,
      duration: 0.23,
      attack: 0.008,
      gain: 0.035
    },
    {
      navigate: [493.88],
      select: [587.33, 880, 1174.66],
      back: [783.99, 587.33],
      enter: [293.66, 440, 587.33, 739.99, 880],
      pause: [369.99, 554.37]
    }
  ),

  palette(
    'arcade',
    'Arcade',
    'Punchy retro-console synthesizers.',
    {
      waveform: 'sawtooth',
      spacing: 0.045,
      duration: 0.055,
      attack: 0.003,
      gain: 0.012
    },
    {
      navigate: [330],
      select: [440, 880],
      back: [440, 220],
      enter: [220, 330, 440, 660, 880],
      pause: [262, 392]
    }
  ),

  palette(
    'dreamscape',
    'Dreamscape',
    'Soft, spacious and ethereal tones.',
    {
      waveform: 'sine',
      spacing: 0.14,
      duration: 0.38,
      attack: 0.065,
      gain: 0.035
    },
    {
      navigate: [329.63],
      select: [440, 659.25],
      back: [440, 293.66],
      enter: [220, 329.63, 493.88, 659.25],
      pause: [261.63, 392]
    }
  ),

  palette(
    'leonida',
    'Midnight Drive',
    'Neon nights and warm electronic smartphone tones.',
    {
      waveform: 'triangle',
      spacing: 0.055,
      duration: 0.13,
      attack: 0.004,
      gain: 0.035
    },
    {
      navigate: [622.25],
      select: [622.25, 932.33],
      back: [622.25, 466.16],
      enter: [311.13, 466.16, 622.25, 932.33],
      pause: [415.30, 622.25]
    }
  ),

  palette(
    'midnight-drift',
    'Midnight Drift',
    'Underground racing beats and metallic synth tones.',
    {
      waveform: 'triangle',
      spacing: 0.045,
      duration: 0.09,
      attack: 0.003,
      gain: 0.035
    },
    {
      navigate: [740],
      select: [740, 988],
      back: [740, 370],
      enter: [370, 554, 740, 988],
      pause: [440, 370]
    }
  )
];

export function resolveAudioPalette(id: string): AudioPalette {
  return AUDIO_PALETTES.find(p => p.id === id)
    ?? WAYSTONE_AUDIO;
}
