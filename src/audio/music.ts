import { scheduleDrift } from './drift';

interface Composition {
  bpm: number;
  waveform: OscillatorType;
  melody: readonly number[];
  bass: readonly number[];
}

const compositions: Record<string, Composition> = {
  waystone: {
    bpm: 76,
    waveform: 'triangle',
    melody: [
      69, 72, 76, 74, 72, 0, 67, 69,
      65, 69, 72, 76, 74, 72, 67, 0
    ],
    bass: [45, 41, 48, 43]
  },
  village: {
    bpm: 96,
    waveform: 'sine',
    melody: [
      64, 67, 69, 0, 71, 67, 64, 62,
      65, 69, 72, 69, 67, 0, 62, 64
    ],
    bass: [48, 45, 41, 43]
  },
  pocket: {
    bpm: 110,
    waveform: 'square',
    melody: [
      72, 76, 74, 79, 76, 74, 72, 0,
      69, 72, 77, 76, 74, 71, 67, 0
    ],
    bass: [48, 45, 41, 43]
  },
  adventure: {
    bpm: 84,
    waveform: 'triangle',
    melody: [
      62, 69, 66, 73, 71, 69, 64, 0,
      67, 74, 71, 76, 73, 69, 66, 0
    ],
    bass: [50, 47, 43, 45]
  },
  arcade: {
    bpm: 118,
    waveform: 'square',
    melody: [
      60, 67, 63, 70, 67, 0, 63, 67,
      58, 65, 62, 69, 65, 62, 58, 0
    ],
    bass: [36, 39, 34, 38]
  },
  dreamscape: {
    bpm: 48,
    waveform: 'sine',
    melody: [
      69, 0, 76, 0, 72, 0, 79, 0,
      65, 0, 72, 0, 67, 0, 74, 0
    ],
    bass: [45, 48, 41, 43]
  },
  leonida: {
    bpm: 98,
    waveform: 'triangle',
    melody: [
      63, 70, 75, 70, 65, 68, 72, 68,
      65, 72, 77, 72, 62, 67, 74, 67
    ],
    bass: [39, 44, 41, 43]
  }
};

function frequency(note: number): number {
  return 440 * Math.pow(2, (note - 69) / 12);
}

export class MusicEngine {
  private timer?: ReturnType<typeof setInterval>;
  private bus?: GainNode;
  private voices = new Set<OscillatorNode>();
  private step = 0;
  private nextTime = 0;

  start(
    context: AudioContext,
    palette: string,
    volume: number
  ) {
    this.stop();

    if (context.state !== 'running') return;

    const composition =
      compositions[palette] ?? compositions.waystone;

    const drift = palette === 'midnight-drift';
    const beat = 60 / (drift ? 138 : composition.bpm);
    const interval = beat / (drift ? 4 : 2);

    const bus = context.createGain();
    bus.gain.value = volume;
    bus.connect(context.destination);

    this.bus = bus;
    this.step = 0;
    this.nextTime = context.currentTime + 0.08;

    const schedule = () => {
      if (context.state !== 'running') return;

      const now = context.currentTime;

      if (this.nextTime < now) {
        this.nextTime = now + 0.05;
      }

      while (this.nextTime < now + 0.2) {
        if (drift) {
          scheduleDrift(
            context, bus, this.step,
            this.nextTime, interval
          );

          this.step++;
          this.nextTime += interval;
          continue;
        }

        const position =
          this.step % composition.melody.length;

        const note = composition.melody[position];

        if (note) {
          this.tone(
            context, bus, note,
            composition.waveform,
            this.nextTime,
            interval * 0.92,
            0.045
          );
        }

        if (position % 4 === 0) {
          const bass =
            composition.bass[
              Math.floor(position / 4) %
              composition.bass.length
            ];

          this.tone(
            context, bus, bass, 'sine',
            this.nextTime,
            interval * 3.8,
            0.065
          );
        }

        this.step++;
        this.nextTime += interval;
      }
    };

    schedule();
    this.timer = setInterval(schedule, 50);
  }

  private tone(
    context: AudioContext,
    bus: GainNode,
    note: number,
    waveform: OscillatorType,
    start: number,
    duration: number,
    level: number
  ) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();

    oscillator.type = waveform;
    oscillator.frequency.value = frequency(note);

    const attack = Math.min(0.035, duration / 4);

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(
      level, start + attack
    );
    gain.gain.exponentialRampToValueAtTime(
      0.0001, start + duration
    );

    oscillator.connect(gain);
    gain.connect(bus);

    this.voices.add(oscillator);

    oscillator.onended = () => {
      this.voices.delete(oscillator);
      oscillator.disconnect();
      gain.disconnect();
    };

    oscillator.start(start);
    oscillator.stop(start + duration);
  }

  setVolume(volume: number) {
    if (this.bus) {
      this.bus.gain.setTargetAtTime(
        volume,
        this.bus.context.currentTime,
        0.025
      );
    }
  }

  stop() {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }

    for (const voice of this.voices) {
      try {
        voice.stop();
      } catch {
        // Already stopped.
      }
    }

    this.voices.clear();
    this.bus?.disconnect();
    this.bus = undefined;
  }
}
