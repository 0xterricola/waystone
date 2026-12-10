const STEPS = [
  75, 0, 75, 78, 0, 73, 75, 0,
  70, 0, 73, 75, 78, 0, 73, 0,
  75, 0, 82, 78, 75, 0, 73, 0,
  70, 73, 0, 75, 73, 70, 0, 0
];

const hz = (note: number) =>
  440 * Math.pow(2, (note - 69) / 12);

export function scheduleDrift(
  ctx: AudioContext,
  bus: GainNode,
  step: number,
  time: number,
  interval: number
) {
  const position = step % 32;
  const beat = step % 16;

  function voice(
    type: OscillatorType,
    from: number,
    to: number,
    duration: number,
    volume: number,
    start = time
  ) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(from, start);
    osc.frequency.exponentialRampToValueAtTime(
      to, start + duration
    );

    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.linearRampToValueAtTime(
      volume, start + 0.003
    );
    gain.gain.exponentialRampToValueAtTime(
      0.0001, start + duration
    );

    osc.connect(gain);
    gain.connect(bus);

    osc.onended = () => {
      osc.disconnect();
      gain.disconnect();
    };

    osc.start(start);
    osc.stop(start + duration);
  }

  function noise(
    duration: number,
    cutoff: number,
    volume: number,
    start = time
  ) {
    const length = Math.ceil(ctx.sampleRate * duration);
    const buffer = ctx.createBuffer(
      1, length, ctx.sampleRate
    );
    const samples = buffer.getChannelData(0);

    for (let i = 0; i < length; i++) {
      samples[i] = Math.random() * 2 - 1;
    }

    const source = ctx.createBufferSource();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    source.buffer = buffer;
    filter.type = 'highpass';
    filter.frequency.value = cutoff;

    gain.gain.setValueAtTime(volume, start);
    gain.gain.exponentialRampToValueAtTime(
      0.0001, start + duration
    );

    source.connect(filter);
    filter.connect(gain);
    gain.connect(bus);

    source.onended = () => {
      source.disconnect();
      filter.disconnect();
      gain.disconnect();
    };

    source.start(start);
  }

  // Punchy kick.
  if ([0, 3, 6, 8, 11, 14].includes(beat)) {
    voice('sine', 150, 42, 0.18, 0.22);
  }

  // Snare and clap.
  if (beat === 4 || beat === 12) {
    noise(0.13, 1400, 0.11);
    voice('triangle', 185, 105, 0.09, 0.045);
  }

  // Closed hats and syncopated rolls.
  noise(
    0.038,
    7800,
    beat % 2 === 0 ? 0.035 : 0.017
  );

  if (beat === 7 || beat === 15) {
    noise(0.025, 8500, 0.028, time + interval / 3);
    noise(0.025, 8500, 0.018, time + interval * 2 / 3);
  }

  // Layered sliding bass.
  if ([0, 6, 8, 14].includes(beat)) {
    const root = position < 16 ? 39 : 34;
    const note = hz(root);

    voice(
      'sine', note * 1.08, note,
      interval * 1.9, 0.18
    );
    voice(
      'triangle', note * 2.04, note * 2,
      interval * 1.8, 0.045
    );
  }

  // Original metallic cowbell melody.
  const note = STEPS[position];

  if (note) {
    const frequency = hz(note);

    voice(
      'square', frequency, frequency,
      interval * 0.8, 0.025
    );
    voice(
      'square', frequency * 1.49, frequency * 1.49,
      interval * 0.65, 0.014
    );
  }
}
