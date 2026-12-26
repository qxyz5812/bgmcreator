import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectView } from "../project";
import { AudioPlayer } from "./player";
import { buildSchedule, midiToFrequency } from "./schedule";

const PUMP_MS = 100;

class FakeParam {
  value = 0;
  targets: number[] = [];
  setValueAtTime(): void {}
  linearRampToValueAtTime(): void {}
  setTargetAtTime(value: number): void {
    this.targets.push(value);
  }
}

class FakeGainNode {
  gain = new FakeParam();
  connections: unknown[] = [];
  disconnectCalls = 0;
  connect(target: unknown): void {
    this.connections.push(target);
  }
  disconnect(): void {
    this.disconnectCalls += 1;
  }
}

class FakeOscillatorNode {
  type = "sine";
  frequency = new FakeParam();
  onended: (() => void) | null = null;
  started: number[] = [];
  stopCalls = 0;
  disconnectCalls = 0;
  connect(): void {}
  disconnect(): void {
    this.disconnectCalls += 1;
  }
  start(when = 0): void {
    this.started.push(when);
  }
  stop(): void {
    this.stopCalls += 1;
  }
}

class FakeBufferSourceNode {
  buffer: FakeAudioBuffer | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  onended: (() => void) | null = null;
  connections: unknown[] = [];
  starts: Array<[number, number | undefined]> = [];
  stopCalls = 0;
  disconnectCalls = 0;
  connect(target: unknown): void {
    this.connections.push(target);
  }
  disconnect(): void {
    this.disconnectCalls += 1;
  }
  start(when = 0, offset?: number): void {
    this.starts.push([when, offset]);
  }
  stop(): void {
    this.stopCalls += 1;
  }
}

class FakeAudioBuffer {
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;
  private readonly data: Float32Array;

  constructor(channels: number, length: number, sampleRate: number) {
    this.numberOfChannels = channels;
    this.length = length;
    this.sampleRate = sampleRate;
    this.data = new Float32Array(length);
  }

  getChannelData(): Float32Array {
    return this.data;
  }
}

class FakeAudioContext {
  currentTime = 0;
  destination = {};
  oscillators: FakeOscillatorNode[] = [];
  gains: FakeGainNode[] = [];
  bufferSources: FakeBufferSourceNode[] = [];
  buffers: FakeAudioBuffer[] = [];
  resumeCalls = 0;
  closed = false;
  resume(): Promise<void> {
    this.resumeCalls += 1;
    return Promise.resolve();
  }
  close(): Promise<void> {
    this.closed = true;
    return Promise.resolve();
  }
  createGain(): FakeGainNode {
    const gain = new FakeGainNode();
    this.gains.push(gain);
    return gain;
  }
  createOscillator(): FakeOscillatorNode {
    const osc = new FakeOscillatorNode();
    this.oscillators.push(osc);
    return osc;
  }
  createBuffer(channels: number, length: number, sampleRate: number): FakeAudioBuffer {
    const buffer = new FakeAudioBuffer(channels, length, sampleRate);
    this.buffers.push(buffer);
    return buffer;
  }
  createBufferSource(): FakeBufferSourceNode {
    const source = new FakeBufferSourceNode();
    this.bufferSources.push(source);
    return source;
  }
}

type NoteSpec = {
  pitch: number;
  start_tick: number;
  duration_ticks: number;
  track_id?: string;
};

function makeProject(options: {
  notes: NoteSpec[];
  tempo: number;
  length: number;
  loop?: { start_tick: number; end_tick: number };
  role?: string;
  instrument?: { source_id: string; preset: string };
  tracks?: Array<{ id: string; source_id: string; preset: string }>;
}): ProjectView {
  const tracks =
    options.tracks?.map((spec) => ({
      id: spec.id,
      name: spec.id,
      role: options.role ?? "melody",
      instrument_ref: { source_id: spec.source_id, preset: spec.preset },
      mixer: { gain_db: 0 },
      notes: options.notes
        .filter((note) => (note.track_id ?? "t") === spec.id)
        .map((note) => ({ ...note, velocity: 100 })),
    })) ?? [
      {
        id: "t",
        name: "Test",
        role: options.role ?? "melody",
        instrument_ref: options.instrument ?? { source_id: "s", preset: "p" },
        mixer: { gain_db: 0 },
        notes: options.notes.map((note) => ({ ...note, velocity: 100 })),
      },
    ];
  return {
    schema_version: "1.0",
    id: "prj_test",
    title: "Test",
    ppq: 480,
    tempo: options.tempo,
    time_signature: { numerator: 4, denominator: 4 },
    key: { tonic: "C", mode: "major" },
    length_ticks: options.length,
    loop: options.loop,
    metadata: { version: "1", source: { kind: "human" } },
    tracks,
  };
}

function startedFrequencies(context: FakeAudioContext): number[] {
  return context.oscillators
    .filter((osc) => osc.started.length > 0)
    .map((osc) => osc.frequency.value);
}

describe("AudioPlayer", () => {
  let context: FakeAudioContext;

  beforeEach(() => {
    vi.useFakeTimers();
    context = new FakeAudioContext();
    vi.stubGlobal("AudioContext", function FakeAudioContextFactory() {
      return context;
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  function runAt(time: number): void {
    context.currentTime = time;
    vi.advanceTimersByTime(PUMP_MS);
  }

  it("schedules notes only inside the lookahead window", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      notes: [
        { pitch: 60, start_tick: 0, duration_ticks: 240 },
        { pitch: 64, start_tick: 960, duration_ticks: 240 },
      ],
    });
    const player = new AudioPlayer();
    expect(player.start(buildSchedule(project, { loop: false }), { t: 1 })).toBe(true);
    expect(context.oscillators).toHaveLength(1);
    expect(context.oscillators[0].frequency.value).toBeCloseTo(midiToFrequency(60), 6);

    runAt(1.9);
    expect(context.oscillators).toHaveLength(2);
    const starts = context.oscillators.map((osc) => osc.started[0]);
    expect(starts[1] - starts[0]).toBeCloseTo(2, 6);
  });

  it("does not reschedule notes inside the lookahead when the mix updates", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      notes: [
        { pitch: 60, start_tick: 240, duration_ticks: 240 },
        { pitch: 64, start_tick: 576, duration_ticks: 240 },
      ],
    });
    const player = new AudioPlayer();
    player.start(buildSchedule(project, { loop: true }), { t: 1 });
    runAt(0.4);
    expect(context.oscillators).toHaveLength(1);

    player.update(buildSchedule(project, { loop: true }), { t: 0.5 });
    runAt(0.4);
    expect(context.oscillators).toHaveLength(1);
    expect(context.oscillators[0].started).toHaveLength(1);

    runAt(1.1);
    expect(context.oscillators).toHaveLength(2);
    expect(startedFrequencies(context).filter((f) => f === midiToFrequency(60))).toHaveLength(1);
    expect(startedFrequencies(context).filter((f) => f === midiToFrequency(64))).toHaveLength(1);
  });

  it("plays the intro from tick 0, then loops from start_tick without drift", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      loop: { start_tick: 480, end_tick: 1440 },
      notes: [
        { pitch: 60, start_tick: 0, duration_ticks: 240 },
        { pitch: 62, start_tick: 480, duration_ticks: 240 },
        { pitch: 64, start_tick: 960, duration_ticks: 240 },
      ],
    });
    const schedule = buildSchedule(project, { loop: true });
    expect(schedule.first.duration).toBeCloseTo(3, 6);
    expect(schedule.repeat.start).toBeCloseTo(1, 6);
    expect(schedule.repeat.duration).toBeCloseTo(2, 6);
    expect(schedule.repeat.notes.map((note) => note.pitch)).toEqual([62, 64]);

    const player = new AudioPlayer();
    player.start(schedule, { t: 1 });
    runAt(0.9);
    runAt(1.9);
    runAt(2.9);

    const intro = context.oscillators.filter((osc) => osc.frequency.value === midiToFrequency(60));
    expect(intro).toHaveLength(1);
    const loopStart = context.oscillators.filter((osc) => osc.frequency.value === midiToFrequency(62));
    expect(loopStart).toHaveLength(2);
    expect(loopStart[1].started[0] - loopStart[0].started[0]).toBeCloseTo(2, 6);

    expect(player.position()).toBeCloseTo(2.82, 6);
    context.currentTime = 3.5;
    expect(player.position()).toBeCloseTo(1.42, 6);
    context.currentTime = 5.5;
    expect(player.position()).toBeCloseTo(1.42, 6);
  });

  it("clears voices and the timer on stop", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      notes: [{ pitch: 60, start_tick: 0, duration_ticks: 240 }],
    });
    const player = new AudioPlayer();
    player.start(buildSchedule(project, { loop: true }), { t: 1 });
    expect(player.playing).toBe(true);

    player.stop();
    expect(player.playing).toBe(false);
    expect(player.position()).toBe(0);
    for (const osc of context.oscillators) expect(osc.disconnectCalls).toBeGreaterThan(0);
  });

  it("stops at the end when loop is off", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      notes: [{ pitch: 60, start_tick: 0, duration_ticks: 240 }],
    });
    const player = new AudioPlayer();
    player.start(buildSchedule(project, { loop: false }), { t: 1 });
    runAt(1);
    expect(player.playing).toBe(true);

    runAt(4.2);
    expect(player.playing).toBe(false);
  });

  it("reports unavailable audio instead of throwing", () => {
    vi.stubGlobal("AudioContext", function BrokenAudioContext() {
      throw new Error("no audio device");
    });
    const player = new AudioPlayer();
    const project = makeProject({
      tempo: 60,
      length: 1920,
      notes: [{ pitch: 60, start_tick: 0, duration_ticks: 240 }],
    });
    expect(player.start(buildSchedule(project, { loop: false }), {})).toBe(false);
    expect(player.playing).toBe(false);
  });

  it("closes the AudioContext on dispose", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      notes: [{ pitch: 60, start_tick: 0, duration_ticks: 240 }],
    });
    const player = new AudioPlayer();
    player.start(buildSchedule(project, { loop: true }), { t: 1 });
    player.dispose();
    expect(context.closed).toBe(true);
    expect(player.playing).toBe(false);
  });

  it.each([
    ["square_lead", "square"],
    ["triangle_bass", "triangle"],
    ["noise_perc", "sawtooth"],
  ] as const)("uses the synth_8bit %s waveform", (preset, expected) => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      notes: [{ pitch: 60, start_tick: 0, duration_ticks: 240 }],
      role: "melody",
      instrument: { source_id: "synth_8bit", preset },
    });
    const player = new AudioPlayer();
    player.start(buildSchedule(project, { loop: false }), { t: 1 });
    expect(context.oscillators).toHaveLength(1);
    expect(context.oscillators[0].type).toBe(expected);
  });

  it("falls back to the role waveform for an unknown sound source", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      notes: [{ pitch: 60, start_tick: 0, duration_ticks: 240 }],
      role: "pad",
      instrument: { source_id: "sf2_general", preset: "square_lead" },
    });
    const player = new AudioPlayer();
    player.start(buildSchedule(project, { loop: false }), { t: 1 });
    expect(context.oscillators).toHaveLength(1);
    expect(context.oscillators[0].type).toBe("sine");
  });

  it("creates/resumes the AudioContext in prepare and reports failure", () => {
    const player = new AudioPlayer();
    expect(player.prepare()).toBe(true);
    expect(context.resumeCalls).toBe(1);
    expect(player.playing).toBe(false);

    const broken = new AudioPlayer();
    const onError = vi.fn();
    broken.onError = onError;
    vi.stubGlobal("AudioContext", function BrokenAudioContext() {
      throw new Error("no audio device");
    });
    expect(broken.prepare()).toBe(false);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("plays external PCM through the shared track gain and start time", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      notes: [{ pitch: 60, start_tick: 0, duration_ticks: 240, track_id: "t_ext" }],
      tracks: [{ id: "t_ext", source_id: "sf2_x", preset: "p" }],
    });
    const pcm = new Int16Array([-32768, 0, 32767]);
    const player = new AudioPlayer();
    expect(
      player.start(
        buildSchedule(project, { loop: false }),
        { t_ext: 0.5 },
        new Map([["t_ext", pcm]]),
      ),
    ).toBe(true);

    expect(context.oscillators).toHaveLength(0);
    expect(context.bufferSources).toHaveLength(1);
    const source = context.bufferSources[0];
    expect(source.buffer).toBe(context.buffers[0]);
    expect(source.buffer?.numberOfChannels).toBe(1);
    expect(source.buffer?.sampleRate).toBe(44100);
    expect(source.buffer?.length).toBe(3);
    expect(Array.from(source.buffer!.getChannelData())).toEqual([-1, 0, 1]);
    expect(source.loop).toBe(false);
    expect(source.starts).toEqual([[0.08, 0]]);

    const master = context.gains[0];
    const trackGain = source.connections[0] as FakeGainNode;
    expect(trackGain).toBeInstanceOf(FakeGainNode);
    expect(trackGain.connections).toContain(master);
    expect(trackGain.gain.targets.at(-1)).toBeCloseTo(0.5, 6);

    player.update(buildSchedule(project, { loop: false }), { t_ext: 0.25 });
    expect(trackGain.gain.targets.at(-1)).toBeCloseTo(0.25, 6);

    player.stop();
    expect(source.stopCalls).toBe(1);
    expect(source.disconnectCalls).toBeGreaterThan(0);
  });

  it("keeps synth_8bit oscillators on the same start time as external buffers", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      notes: [
        { pitch: 60, start_tick: 0, duration_ticks: 240, track_id: "t_synth" },
        { pitch: 64, start_tick: 0, duration_ticks: 240, track_id: "t_ext" },
      ],
      tracks: [
        { id: "t_synth", source_id: "synth_8bit", preset: "square_lead" },
        { id: "t_ext", source_id: "sf2_x", preset: "p" },
      ],
    });
    const player = new AudioPlayer();
    player.start(
      buildSchedule(project, { loop: false }),
      { t_synth: 1, t_ext: 1 },
      new Map([["t_ext", new Int16Array([1, 2, 3])]]),
    );
    expect(context.oscillators).toHaveLength(1);
    expect(context.bufferSources).toHaveLength(1);
    expect(context.oscillators[0].started[0]).toBeCloseTo(0.08, 6);
    expect(context.bufferSources[0].starts[0][0]).toBeCloseTo(0.08, 6);
    const master = context.gains[0];
    const trackGains = context.gains.filter((gain) => gain.connections.includes(master));
    expect(trackGains).toHaveLength(2);
    expect(trackGains).toContain(context.bufferSources[0].connections[0]);
    const voiceGain = context.gains.find((gain) =>
      trackGains.some((trackGain) => gain.connections.includes(trackGain)),
    );
    expect(voiceGain).toBeDefined();
  });

  it("maps an explicit loop window to rounded sample loopStart/loopEnd and clears loop when off", () => {
    const project = makeProject({
      tempo: 96,
      length: 7680,
      loop: { start_tick: 480, end_tick: 960 },
      notes: [{ pitch: 60, start_tick: 0, duration_ticks: 240, track_id: "t_ext" }],
      tracks: [{ id: "t_ext", source_id: "sf2_x", preset: "p" }],
    });
    const pcm = new Int16Array([1, 2, 3]);
    const player = new AudioPlayer();
    player.start(
      buildSchedule(project, { loop: true }),
      { t_ext: 1 },
      new Map([["t_ext", pcm]]),
      { start: 27563 / 44100, end: 55125 / 44100 },
    );
    const source = context.bufferSources[0];
    expect(source.loop).toBe(true);
    expect(source.loopStart).toBeCloseTo(27563 / 44100, 8);
    expect(source.loopEnd).toBeCloseTo(55125 / 44100, 8);
    expect(source.starts).toEqual([[0.08, 0]]);
    player.stop();

    const linear = new AudioPlayer();
    linear.start(
      buildSchedule(project, { loop: false }),
      { t_ext: 1 },
      new Map([["t_ext", pcm]]),
      null,
    );
    expect(context.bufferSources[1].loop).toBe(false);
  });

  it("loops the whole external buffer when loopOn has no usable project loop", () => {
    const noLoop = makeProject({
      tempo: 60,
      length: 1920,
      notes: [{ pitch: 60, start_tick: 0, duration_ticks: 240, track_id: "t_ext" }],
      tracks: [{ id: "t_ext", source_id: "sf2_x", preset: "p" }],
    });
    const pcm = new Int16Array([1, 2, 3, 4]);
    const player = new AudioPlayer();
    player.start(
      buildSchedule(noLoop, { loop: true }),
      { t_ext: 1 },
      new Map([["t_ext", pcm]]),
      { start: 0, end: null },
    );
    const wholeSource = context.bufferSources[0];
    expect(wholeSource.loop).toBe(true);
    expect(wholeSource.loopStart).toBe(0);
    expect(wholeSource.loopEnd).toBeCloseTo(4 / 44100, 10);
    player.stop();

    const invalidLoop = makeProject({
      tempo: 60,
      length: 1920,
      loop: { start_tick: 3840, end_tick: 1920 },
      notes: [{ pitch: 60, start_tick: 0, duration_ticks: 240, track_id: "t_ext" }],
      tracks: [{ id: "t_ext", source_id: "sf2_x", preset: "p" }],
    });
    const invalidPlayer = new AudioPlayer();
    invalidPlayer.start(
      buildSchedule(invalidLoop, { loop: true }),
      { t_ext: 1 },
      new Map([["t_ext", pcm]]),
      { start: 0, end: null },
    );
    const invalidSource = context.bufferSources[1];
    expect(invalidSource.loop).toBe(true);
    expect(invalidSource.loopStart).toBe(0);
    expect(invalidSource.loopEnd).toBeCloseTo(4 / 44100, 10);
  });

  it("treats null external PCM as silent without scheduling oscillators", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      notes: [{ pitch: 60, start_tick: 0, duration_ticks: 240, track_id: "t_ext" }],
      tracks: [{ id: "t_ext", source_id: "sf2_x", preset: "p" }],
    });
    const player = new AudioPlayer();
    player.start(
      buildSchedule(project, { loop: false }),
      { t_ext: 1 },
      new Map([["t_ext", null]]),
    );
    expect(context.bufferSources).toHaveLength(0);
    expect(context.oscillators).toHaveLength(0);
    expect(player.playing).toBe(true);
  });

  it("cleans up external buffer sources on dispose and natural end", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      notes: [{ pitch: 60, start_tick: 0, duration_ticks: 240, track_id: "t_ext" }],
      tracks: [{ id: "t_ext", source_id: "sf2_x", preset: "p" }],
    });
    const player = new AudioPlayer();
    player.start(
      buildSchedule(project, { loop: true }),
      { t_ext: 1 },
      new Map([["t_ext", new Int16Array([1, 2, 3])]]),
    );
    const natural = context.bufferSources[0];
    natural.onended?.();
    expect(natural.disconnectCalls).toBeGreaterThan(0);

    const second = new AudioPlayer();
    second.start(
      buildSchedule(project, { loop: true }),
      { t_ext: 1 },
      new Map([["t_ext", new Int16Array([1, 2, 3])]]),
    );
    const source = context.bufferSources[1];
    second.dispose();
    expect(context.closed).toBe(true);
    expect(source.stopCalls).toBe(1);
    expect(source.disconnectCalls).toBeGreaterThan(0);
  });

  it("starts from a linear offset and stops after the remaining duration", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      notes: [
        { pitch: 60, start_tick: 0, duration_ticks: 240 },
        { pitch: 62, start_tick: 480, duration_ticks: 240 },
        { pitch: 64, start_tick: 960, duration_ticks: 240 },
      ],
    });
    const player = new AudioPlayer();
    expect(
      player.start(
        buildSchedule(project, { loop: false }),
        { t: 1 },
        undefined,
        undefined,
        1.5,
      ),
    ).toBe(true);
    expect(player.position()).toBeCloseTo(1.5, 6);
    expect(context.oscillators).toHaveLength(0);

    runAt(0.35);
    expect(context.oscillators).toHaveLength(1);
    expect(context.oscillators[0].frequency.value).toBeCloseTo(midiToFrequency(64), 6);
    expect(context.oscillators[0].started[0]).toBeCloseTo(0.08 + 0.5, 6);
    expect(startedFrequencies(context)).not.toContain(midiToFrequency(60));
    expect(startedFrequencies(context)).not.toContain(midiToFrequency(62));
    expect(player.position()).toBeCloseTo(1.77, 6);

    runAt(2.5);
    expect(player.playing).toBe(true);
    expect(player.position()).toBeCloseTo(3.92, 6);
    runAt(2.7);
    expect(player.playing).toBe(false);
    expect(player.position()).toBe(0);
  });

  it("skips intro notes before a loop offset and keeps repeat timing stable", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      loop: { start_tick: 480, end_tick: 1440 },
      notes: [
        { pitch: 60, start_tick: 0, duration_ticks: 240 },
        { pitch: 62, start_tick: 480, duration_ticks: 240 },
        { pitch: 64, start_tick: 960, duration_ticks: 240 },
      ],
    });
    const player = new AudioPlayer();
    player.start(buildSchedule(project, { loop: true }), { t: 1 }, undefined, undefined, 0.5);
    expect(context.oscillators).toHaveLength(0);
    runAt(0.4);
    runAt(1.4);
    runAt(2.4);
    runAt(3.4);
    runAt(4.4);

    expect(startedFrequencies(context).filter((f) => f === midiToFrequency(60))).toHaveLength(0);
    const loopStart = context.oscillators.filter(
      (osc) => osc.frequency.value === midiToFrequency(62),
    );
    const loopMid = context.oscillators.filter(
      (osc) => osc.frequency.value === midiToFrequency(64),
    );
    expect(loopStart).toHaveLength(3);
    expect(loopStart[0].started[0]).toBeCloseTo(0.58, 6);
    expect(loopStart[1].started[0]).toBeCloseTo(2.58, 6);
    expect(loopStart[2].started[0]).toBeCloseTo(4.58, 6);
    expect(loopStart[1].started[0] - loopStart[0].started[0]).toBeCloseTo(2, 6);
    expect(loopStart[2].started[0] - loopStart[1].started[0]).toBeCloseTo(2, 6);
    expect(loopMid).toHaveLength(2);
    expect(loopMid[0].started[0]).toBeCloseTo(1.58, 6);
    expect(loopMid[1].started[0]).toBeCloseTo(3.58, 6);
    expect(loopMid[1].started[0] - loopMid[0].started[0]).toBeCloseTo(2, 6);
    expect(player.position()).toBeCloseTo(2.82, 6);
  });

  it("keeps loop timing stable when starting inside the loop window", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      loop: { start_tick: 480, end_tick: 1440 },
      notes: [
        { pitch: 60, start_tick: 0, duration_ticks: 240 },
        { pitch: 62, start_tick: 480, duration_ticks: 240 },
        { pitch: 64, start_tick: 960, duration_ticks: 240 },
      ],
    });
    const player = new AudioPlayer();
    player.start(buildSchedule(project, { loop: true }), { t: 1 }, undefined, undefined, 1.5);
    runAt(0.4);
    runAt(1.4);
    runAt(2.4);
    runAt(3.4);

    expect(startedFrequencies(context).filter((f) => f === midiToFrequency(60))).toHaveLength(0);
    const first = context.oscillators.find((osc) => osc.frequency.value === midiToFrequency(64));
    const loopMid = context.oscillators.filter(
      (osc) => osc.frequency.value === midiToFrequency(64),
    );
    const loopStart = context.oscillators.filter(
      (osc) => osc.frequency.value === midiToFrequency(62),
    );
    expect(first?.started[0]).toBeCloseTo(0.58, 6);
    expect(loopMid).toHaveLength(2);
    expect(loopMid[1].started[0] - loopMid[0].started[0]).toBeCloseTo(2, 6);
    expect(loopStart).toHaveLength(2);
    expect(loopStart[0].started[0]).toBeCloseTo(1.58, 6);
    expect(loopStart[1].started[0] - loopStart[0].started[0]).toBeCloseTo(2, 6);
    expect(player.position()).toBeCloseTo(2.82, 6);
  });

  it("starts looping repeats immediately when the offset equals the first pass end", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      loop: { start_tick: 480, end_tick: 1440 },
      notes: [
        { pitch: 60, start_tick: 0, duration_ticks: 240 },
        { pitch: 62, start_tick: 480, duration_ticks: 240 },
        { pitch: 64, start_tick: 960, duration_ticks: 240 },
      ],
    });
    const player = new AudioPlayer();
    player.start(buildSchedule(project, { loop: true }), { t: 1 }, undefined, undefined, 3);
    expect(startedFrequencies(context)).toEqual([midiToFrequency(62)]);
    expect(context.oscillators[0].started[0]).toBeCloseTo(0.08, 6);
    expect(startedFrequencies(context)).not.toContain(midiToFrequency(60));
    runAt(0.9);
    runAt(1.9);
    const loopStart = context.oscillators.filter(
      (osc) => osc.frequency.value === midiToFrequency(62),
    );
    const loopMid = context.oscillators.filter(
      (osc) => osc.frequency.value === midiToFrequency(64),
    );
    expect(loopStart).toHaveLength(2);
    expect(loopMid).toHaveLength(1);
    expect(loopStart[1].started[0] - loopStart[0].started[0]).toBeCloseTo(2, 6);
    expect(loopMid[0].started[0] - loopStart[0].started[0]).toBeCloseTo(1, 6);
    expect(player.position()).toBeCloseTo(2.82, 6);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
    "treats offset %s as zero",
    (offset) => {
      const project = makeProject({
        tempo: 60,
        length: 1920,
        notes: [{ pitch: 60, start_tick: 0, duration_ticks: 240 }],
      });
      const player = new AudioPlayer();
      player.start(
        buildSchedule(project, { loop: false }),
        { t: 1 },
        undefined,
        undefined,
        offset,
      );
      expect(context.oscillators).toHaveLength(1);
      expect(context.oscillators[0].started[0]).toBeCloseTo(0.08, 6);
    },
  );

  it("keeps the resumed offset when paused during the start delay", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      notes: [
        { pitch: 60, start_tick: 0, duration_ticks: 240 },
        { pitch: 64, start_tick: 960, duration_ticks: 240 },
      ],
    });
    const player = new AudioPlayer();
    player.start(buildSchedule(project, { loop: false }), { t: 1 }, undefined, undefined, 1.5);
    const pausedAt = player.position();
    expect(pausedAt).toBeCloseTo(1.5, 6);
    player.stop();
    expect(pausedAt).toBeCloseTo(1.5, 6);
    expect(player.position()).toBe(0);
  });

  it("clamps offsets past the first pass end and stops after the remaining duration", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      notes: [{ pitch: 60, start_tick: 0, duration_ticks: 240 }],
    });
    const player = new AudioPlayer();
    expect(
      player.start(
        buildSchedule(project, { loop: false }),
        { t: 1 },
        undefined,
        undefined,
        10,
      ),
    ).toBe(true);
    expect(player.position()).toBeCloseTo(4, 6);
    expect(context.oscillators).toHaveLength(0);
    runAt(0.1);
    expect(player.playing).toBe(true);
    expect(player.position()).toBeCloseTo(4, 6);
    runAt(0.2);
    expect(player.playing).toBe(false);
    expect(player.position()).toBe(0);
  });

  it("clamps looping offsets to the loop end and starts repeats immediately", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      loop: { start_tick: 480, end_tick: 1440 },
      notes: [
        { pitch: 60, start_tick: 0, duration_ticks: 240 },
        { pitch: 62, start_tick: 480, duration_ticks: 240 },
        { pitch: 64, start_tick: 960, duration_ticks: 240 },
      ],
    });
    const player = new AudioPlayer();
    expect(
      player.start(
        buildSchedule(project, { loop: true }),
        { t: 1 },
        undefined,
        undefined,
        10,
      ),
    ).toBe(true);
    expect(player.position()).toBeCloseTo(3, 6);
    expect(startedFrequencies(context)).toEqual([midiToFrequency(62)]);
    expect(context.oscillators[0].started[0]).toBeCloseTo(0.08, 6);
    runAt(0.9);
    expect(player.position()).toBeCloseTo(1.82, 6);
  });

  it("does not retrigger lookahead notes after an offset update", () => {
    const project = makeProject({
      tempo: 60,
      length: 2400,
      notes: [
        { pitch: 60, start_tick: 0, duration_ticks: 240 },
        { pitch: 62, start_tick: 480, duration_ticks: 240 },
        { pitch: 64, start_tick: 960, duration_ticks: 240 },
        { pitch: 65, start_tick: 1440, duration_ticks: 240 },
      ],
    });
    const player = new AudioPlayer();
    player.start(buildSchedule(project, { loop: false }), { t: 1 }, undefined, undefined, 1.5);
    runAt(0.4);
    expect(context.oscillators).toHaveLength(1);
    expect(context.oscillators[0].frequency.value).toBeCloseTo(midiToFrequency(64), 6);

    player.update(buildSchedule(project, { loop: false }), { t: 0.5 });
    runAt(0.4);
    expect(context.oscillators).toHaveLength(1);
    expect(context.oscillators[0].started).toHaveLength(1);

    runAt(1.4);
    expect(context.oscillators).toHaveLength(2);
    expect(startedFrequencies(context).filter((f) => f === midiToFrequency(60))).toHaveLength(0);
    expect(startedFrequencies(context).filter((f) => f === midiToFrequency(62))).toHaveLength(0);
    expect(context.oscillators[1].frequency.value).toBeCloseTo(midiToFrequency(65), 6);
    expect(context.oscillators[1].started[0]).toBeCloseTo(0.08 + 1.5, 6);
  });

  it("passes the start offset to external buffers and clamps to the buffer length", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      notes: [{ pitch: 60, start_tick: 0, duration_ticks: 240, track_id: "t_ext" }],
      tracks: [{ id: "t_ext", source_id: "sf2_x", preset: "p" }],
    });
    const pcm = new Int16Array(44100);
    const player = new AudioPlayer();
    player.start(
      buildSchedule(project, { loop: false }),
      { t_ext: 1 },
      new Map([["t_ext", pcm]]),
      null,
      0.25,
    );
    expect(context.bufferSources[0].loop).toBe(false);
    expect(context.bufferSources[0].starts).toEqual([[0.08, 0.25]]);
    player.stop();

    const clamped = new AudioPlayer();
    clamped.start(
      buildSchedule(project, { loop: false }),
      { t_ext: 1 },
      new Map([["t_ext", pcm]]),
      null,
      5,
    );
    expect(context.bufferSources[1].starts).toEqual([[0.08, 1]]);
  });

  it("wraps external loop offsets into the loop window and keeps loop settings", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      loop: { start_tick: 480, end_tick: 1440 },
      notes: [{ pitch: 60, start_tick: 0, duration_ticks: 240, track_id: "t_ext" }],
      tracks: [{ id: "t_ext", source_id: "sf2_x", preset: "p" }],
    });
    const schedule = buildSchedule(project, { loop: true });
    const pcm = new Int16Array(44100 * 2);
    const loop = { start: 0.5, end: 1.5 };

    const player = new AudioPlayer();
    player.start(schedule, { t_ext: 1 }, new Map([["t_ext", pcm]]), loop, 1.75);
    const source = context.bufferSources[0];
    expect(source.loop).toBe(true);
    expect(source.loopStart).toBe(0.5);
    expect(source.loopEnd).toBe(1.5);
    expect(source.starts[0][1]).toBeCloseTo(0.75, 8);
    player.stop();

    const inside = new AudioPlayer();
    inside.start(schedule, { t_ext: 1 }, new Map([["t_ext", pcm]]), loop, 0.9);
    expect(context.bufferSources[1].starts[0][1]).toBeCloseTo(0.9, 8);
    inside.stop();

    const atEnd = new AudioPlayer();
    atEnd.start(schedule, { t_ext: 1 }, new Map([["t_ext", pcm]]), loop, 1.5);
    expect(context.bufferSources[2].starts[0][1]).toBeCloseTo(0.5, 8);
  });

  it("starts external PCM inside the intro before loopStart without wrapping", () => {
    const project = makeProject({
      tempo: 60,
      length: 1920,
      loop: { start_tick: 480, end_tick: 1440 },
      notes: [{ pitch: 60, start_tick: 0, duration_ticks: 240, track_id: "t_ext" }],
      tracks: [{ id: "t_ext", source_id: "sf2_x", preset: "p" }],
    });
    const schedule = buildSchedule(project, { loop: true });
    const pcm = new Int16Array(44100 * 4);
    const loop = { start: 1, end: 3 };
    const player = new AudioPlayer();
    player.start(schedule, { t_ext: 1 }, new Map([["t_ext", pcm]]), loop, 0.5);
    const source = context.bufferSources[0];
    expect(source.loop).toBe(true);
    expect(source.loopStart).toBe(1);
    expect(source.loopEnd).toBe(3);
    expect(source.starts).toEqual([[0.08, 0.5]]);
    expect(player.position()).toBeCloseTo(0.5, 6);
    runAt(3);
    expect(player.position()).toBeCloseTo(1.42, 6);
  });
});
