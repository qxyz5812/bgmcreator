import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectView } from "../project";
import { AudioPlayer } from "./player";
import { buildSchedule, midiToFrequency } from "./schedule";

const PUMP_MS = 100;

class FakeParam {
  value = 0;
  setValueAtTime(): void {}
  linearRampToValueAtTime(): void {}
  setTargetAtTime(): void {}
}

class FakeGainNode {
  gain = new FakeParam();
  disconnectCalls = 0;
  connect(): void {}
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

class FakeAudioContext {
  currentTime = 0;
  destination = {};
  oscillators: FakeOscillatorNode[] = [];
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
    return new FakeGainNode();
  }
  createOscillator(): FakeOscillatorNode {
    const osc = new FakeOscillatorNode();
    this.oscillators.push(osc);
    return osc;
  }
}

type NoteSpec = { pitch: number; start_tick: number; duration_ticks: number };

function makeProject(options: {
  notes: NoteSpec[];
  tempo: number;
  length: number;
  loop?: { start_tick: number; end_tick: number };
  role?: string;
  instrument?: { source_id: string; preset: string };
}): ProjectView {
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
    tracks: [
      {
        id: "t",
        name: "Test",
        role: options.role ?? "melody",
        instrument_ref: options.instrument ?? { source_id: "s", preset: "p" },
        mixer: { gain_db: 0 },
        notes: options.notes.map((note) => ({ ...note, velocity: 100 })),
      },
    ],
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
});
