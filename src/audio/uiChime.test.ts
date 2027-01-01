import { afterEach, describe, expect, it, vi } from "vitest";

import { UI_CHIME_SPECS, createUiChime } from "./uiChime";

class FakeAudioParam {
  events: Array<{ type: string; value: number; time: number }> = [];

  setValueAtTime(value: number, time: number) {
    this.events.push({ type: "set", value, time });
  }

  linearRampToValueAtTime(value: number, time: number) {
    this.events.push({ type: "ramp", value, time });
  }
}

class FakeGainNode {
  gain = new FakeAudioParam();
  connected: unknown[] = [];
  disconnect = vi.fn();

  connect(node: unknown) {
    this.connected.push(node);
  }
}

class FakeOscillatorNode {
  type = "sine";
  frequency = new FakeAudioParam();
  connected: unknown[] = [];
  started: number[] = [];
  stopped: number[] = [];
  disconnect = vi.fn();

  constructor(private readonly shouldThrowOnStart: () => boolean) {}

  connect(node: unknown) {
    this.connected.push(node);
  }

  start(time: number) {
    if (this.shouldThrowOnStart()) throw new Error("audio start failed");
    this.started.push(time);
  }

  stop(time: number) {
    this.stopped.push(time);
  }
}

class FakeAudioContext {
  state: AudioContextState = "suspended";
  currentTime = 1.5;
  destination = { name: "destination" };
  resumeCalls = 0;
  resumeFails = false;
  oscillatorThrows = false;
  startThrows = false;
  oscillators: FakeOscillatorNode[] = [];
  gains: FakeGainNode[] = [];

  async resume() {
    this.resumeCalls += 1;
    if (this.resumeFails) throw new Error("autoplay blocked");
    this.state = "running";
  }

  createOscillator() {
    if (this.oscillatorThrows) throw new Error("no oscillator");
    const oscillator = new FakeOscillatorNode(() => this.startThrows);
    this.oscillators.push(oscillator);
    return oscillator;
  }

  createGain() {
    const gain = new FakeGainNode();
    this.gains.push(gain);
    return gain;
  }
}

let contexts: FakeAudioContext[] = [];
class TrackedAudioContext extends FakeAudioContext {
  constructor() {
    super();
    contexts.push(this);
  }
}

function installAudioContext(): { readonly current: FakeAudioContext } {
  contexts = [];
  vi.stubGlobal("AudioContext", TrackedAudioContext);
  return {
    get current() {
      return contexts[0]!;
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ui chime specs", () => {
  it("provides distinct, short, zero-ended success and failure chimes", () => {
    const success = UI_CHIME_SPECS.success;
    const failure = UI_CHIME_SPECS.failure;
    expect(success).not.toEqual(failure);
    expect(success.notes[0]!.frequency).not.toBe(failure.notes[0]!.frequency);
    expect(success.notes[0]!.waveform).not.toBe(failure.notes[0]!.waveform);

    for (const spec of [success, failure]) {
      expect(spec.durationMs).toBeGreaterThan(0);
      expect(spec.durationMs).toBeLessThanOrEqual(500);
      expect(spec.notes.length).toBeGreaterThan(0);
      for (const note of spec.notes) {
        expect(note.frequency).toBeGreaterThan(0);
        expect(note.gain).toBeGreaterThan(0);
        expect(note.gain).toBeLessThanOrEqual(0.25);
        expect(note.startMs).toBeGreaterThanOrEqual(0);
        expect(note.durationMs).toBeGreaterThan(0);
        expect(note.startMs + note.durationMs).toBeLessThanOrEqual(spec.durationMs);
        expect(note.fadeInMs).toBeGreaterThan(0);
        expect(note.fadeOutMs).toBeGreaterThan(0);
        expect(note.fadeInMs + note.fadeOutMs).toBeLessThanOrEqual(note.durationMs);
      }
    }
    const serialized = JSON.stringify(UI_CHIME_SPECS);
    expect(serialized).not.toContain("http");
    expect(serialized).not.toContain("url");
    expect(serialized).not.toContain("src");
  });
});

describe("ui chime player", () => {
  it("prepares (creates and resumes) a context synchronously inside the gesture", () => {
    const audio = installAudioContext();
    const player = createUiChime();
    expect(contexts).toHaveLength(0);

    player.prepare();
    expect(contexts).toHaveLength(1);
    expect(audio.current.resumeCalls).toBe(1);
    expect(audio.current.state).toBe("running");

    player.prepare();
    expect(contexts).toHaveLength(1);
    expect(audio.current.resumeCalls).toBe(1);
  });

  it("plays success and failure chimes with fades from and to zero", async () => {
    const audio = installAudioContext();
    const player = createUiChime();
    player.prepare();

    await player.play("success");
    const context = audio.current;
    expect(context.oscillators.map((osc) => osc.type)).toEqual(["sine", "sine"]);
    expect(
      context.oscillators.map((osc) => osc.frequency.events[0]!.value),
    ).toEqual([660, 880]);
    for (let index = 0; index < context.oscillators.length; index += 1) {
      const oscillator = context.oscillators[index]!;
      const gain = context.gains[index]!;
      expect(gain.connected).toContain(context.destination);
      const first = gain.gain.events[0]!;
      const last = gain.gain.events[gain.gain.events.length - 1]!;
      expect(first.value).toBe(0);
      expect(last.type).toBe("ramp");
      expect(last.value).toBe(0);
      expect(last.time - oscillator.started[0]!).toBeLessThanOrEqual(0.5);
      expect(gain.gain.events.some((event) => event.type === "ramp" && event.value > 0)).toBe(
        true,
      );
    }

    const beforeFailure = context.oscillators.length;
    await player.play("failure");
    const failureOscillators = context.oscillators.slice(beforeFailure);
    expect(failureOscillators.map((osc) => osc.type)).toEqual(["triangle", "triangle"]);
    expect(failureOscillators.map((osc) => osc.frequency.events[0]!.value)).toEqual([220, 165]);
  });

  it("stays silent and never throws when AudioContext is missing", async () => {
    vi.stubGlobal("AudioContext", undefined);
    vi.stubGlobal("webkitAudioContext", undefined);
    const player = createUiChime();
    expect(() => player.prepare()).not.toThrow();
    await expect(player.play("success")).resolves.toBeUndefined();
  });

  it("swallows resume rejection, node creation and start failures", async () => {
    const audio = installAudioContext();
    const player = createUiChime();
    player.prepare();
    const context = audio.current;
    context.state = "suspended";
    context.resumeFails = true;
    expect(() => player.prepare()).not.toThrow();
    await Promise.resolve();
    await expect(player.play("failure")).resolves.toBeUndefined();
    expect(context.oscillators).toHaveLength(0);

    context.resumeFails = false;
    context.state = "running";
    context.oscillatorThrows = true;
    await expect(player.play("success")).resolves.toBeUndefined();
    context.oscillatorThrows = false;
    context.startThrows = true;
    await expect(player.play("success")).resolves.toBeUndefined();
  });

  it("does not touch fetch or external resources", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    installAudioContext();
    const player = createUiChime();
    player.prepare();
    await player.play("success");
    await player.play("failure");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
