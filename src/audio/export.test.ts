import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import { parseProject, type ProjectView } from "../project";
import { MASTER_GAIN } from "./player";
import { buildSchedule, trackMix } from "./schedule";
import {
  MAX_EXPORT_SECONDS,
  buildManifest,
  encodeProjectWav,
  exportFileNames,
  exportFrameCount,
  exportProject,
  loopSamples,
  projectDurationSeconds,
  renderProject,
} from "./export";

const demoProject = parseProject(JSON.stringify(demo)).project;
if (!demoProject) throw new Error("demo fixture must parse");

function fakeBuffer(frames: number, channels = 2, sampleRate = 44100): AudioBuffer {
  const data = Array.from({ length: channels }, () => new Float32Array(frames));
  return {
    numberOfChannels: channels,
    sampleRate,
    length: frames,
    getChannelData: (channel: number) => data[channel],
  } as unknown as AudioBuffer;
}

function withoutLoop(project: ProjectView): ProjectView {
  return { ...project, loop: undefined };
}

describe("projectDurationSeconds", () => {
  it("returns 10 seconds for the demo", () => {
    expect(projectDurationSeconds(demoProject)).toBeCloseTo(10, 6);
  });
});

describe("loopSamples", () => {
  it("maps the demo loop to the whole song", () => {
    expect(loopSamples(demoProject)).toEqual({ startSample: 0, endSample: 441000 });
  });

  it("converts a late loop window to samples", () => {
    const looped: ProjectView = { ...demoProject, loop: { start_tick: 1920, end_tick: 3840 } };
    expect(loopSamples(looped)).toEqual({ startSample: 110250, endSample: 220500 }); // 2.5 s – 5 s
  });

  it("returns null when the project has no loop", () => {
    expect(loopSamples(withoutLoop(demoProject))).toBeNull();
  });

  it("ignores an invalid loop window", () => {
    const broken: ProjectView = { ...demoProject, loop: { start_tick: 7680, end_tick: 0 } };
    expect(loopSamples(broken)).toBeNull();
  });
});

describe("exportFileNames", () => {
  it("uses the project id for both files", () => {
    expect(exportFileNames(demoProject)).toEqual({
      wav: "prj_demo_001.wav",
      manifest: "prj_demo_001.manifest.json",
    });
  });

  it("falls back to project when the id is empty", () => {
    expect(exportFileNames({ ...demoProject, id: "" })).toEqual({
      wav: "project.wav",
      manifest: "project.manifest.json",
    });
  });
});

describe("buildManifest", () => {
  it("describes the demo render and its loop", () => {
    const manifest = buildManifest(demoProject, { createdAt: "2026-12-08T12:00:00.000Z" });

    expect(manifest).toEqual({
      format: "bgm-tools-wav",
      format_version: "1.0",
      project_id: "prj_demo_001",
      project_schema_version: "1.0",
      title: "Village Theme (demo)",
      tempo: 96,
      ppq: 480,
      time_signature: { numerator: 4, denominator: 4 },
      key: { tonic: "C", mode: "major" },
      length_seconds: 10,
      frames: 441000,
      sample_rate: 44100,
      channels: 2,
      bit_depth: 16,
      loop: {
        start_seconds: 0,
        end_seconds: 10,
        start_sample: 0,
        end_sample: 441000,
      },
      files: { wav: "prj_demo_001.wav" },
      created_at: "2026-12-08T12:00:00.000Z",
    });
  });

  it("omits the loop when the project is linear", () => {
    const manifest = buildManifest(withoutLoop(demoProject));
    expect(manifest.loop).toBeUndefined();
    expect(Date.parse(manifest.created_at)).not.toBeNaN();
  });

  it("uses the same project fallback as the file names for an empty id", () => {
    const manifest = buildManifest({ ...demoProject, id: "" });
    expect(manifest.project_id).toBe("project");
    expect(manifest.files.wav).toBe("project.wav");
  });

  it("takes the frame count from the rendered buffer", () => {
    expect(buildManifest(demoProject, { frames: 123 }).frames).toBe(123);
  });
});

describe("encodeProjectWav", () => {
  it("writes smpl for the demo loop", () => {
    const bytes = encodeProjectWav(fakeBuffer(10), demoProject);
    const header = new DataView(bytes.buffer);
    const dataBytes = header.getUint32(40, true);
    const smpl = 44 + dataBytes;

    expect(String.fromCharCode(...bytes.subarray(smpl, smpl + 4))).toBe("smpl");
    expect(header.getUint32(smpl + 8 + 44, true)).toBe(0); // start sample
    expect(header.getUint32(smpl + 8 + 48, true)).toBe(440999); // end sample, inclusive
  });

  it("writes no smpl without a loop", () => {
    const bytes = encodeProjectWav(fakeBuffer(10), withoutLoop(demoProject));
    const header = new DataView(bytes.buffer);
    expect(header.getUint32(40, true)).toBe(10 * 2 * 2);
    expect(bytes.length).toBe(44 + 40);
  });

  it("rejects an invalid loop instead of dropping smpl silently", () => {
    const broken: ProjectView = { ...demoProject, loop: { start_tick: 0, end_tick: 99999 } };
    expect(() => encodeProjectWav(fakeBuffer(10), broken)).toThrow(/Invalid loop/);
  });
});

describe("exportFrameCount", () => {
  it("covers the demo exactly", () => {
    expect(exportFrameCount(demoProject)).toBe(441000);
  });

  it("rejects projects longer than the export cap", () => {
    const long: ProjectView = { ...demoProject, tempo: 20, length_ticks: 192000 }; // 1200 s
    expect(projectDurationSeconds(long)).toBeGreaterThan(MAX_EXPORT_SECONDS);
    expect(() => exportFrameCount(long)).toThrow(/capped/);
  });
});

class FakeParam {
  value = 0;
  setValueAtTime(): void {}
  linearRampToValueAtTime(): void {}
  setTargetAtTime(): void {}
}

class FakeGainNode {
  gain = new FakeParam();
  connections: unknown[] = [];
  connect(target: unknown): void {
    this.connections.push(target);
  }
  disconnect(): void {}
}

class FakeOscillatorNode {
  type = "sine";
  frequency = new FakeParam();
  starts: number[] = [];
  stops: number[] = [];
  connect(): void {}
  disconnect(): void {}
  start(when = 0): void {
    this.starts.push(when);
  }
  stop(when = 0): void {
    this.stops.push(when);
  }
}

class FakeOfflineAudioContext {
  static instances: FakeOfflineAudioContext[] = [];
  currentTime = 0;
  destination = {};
  gains: FakeGainNode[] = [];
  oscillators: FakeOscillatorNode[] = [];
  rendered = false;
  readonly numberOfChannels: number;
  readonly length: number;
  readonly sampleRate: number;

  constructor(numberOfChannels: number, length: number, sampleRate: number) {
    this.numberOfChannels = numberOfChannels;
    this.length = length;
    this.sampleRate = sampleRate;
    FakeOfflineAudioContext.instances.push(this);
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

  startRendering(): Promise<AudioBuffer> {
    this.rendered = true;
    return Promise.resolve(fakeBuffer(this.length, this.numberOfChannels, this.sampleRate));
  }
}

/** Track gains are the ones wired straight into the master gain. */
function trackGains(context: FakeOfflineAudioContext): FakeGainNode[] {
  const master = context.gains[0];
  return context.gains.filter((gain) => gain !== master && gain.connections.includes(master));
}

function lastContext(): FakeOfflineAudioContext {
  const context = FakeOfflineAudioContext.instances.at(-1);
  if (!context) throw new Error("no offline context was created");
  return context;
}

function stubOfflineAudio(): void {
  FakeOfflineAudioContext.instances = [];
  vi.stubGlobal("OfflineAudioContext", FakeOfflineAudioContext);
}

const byValue = (a: number, b: number) => a - b;

describe("renderProject", () => {
  beforeEach(stubOfflineAudio);
  afterEach(() => vi.unstubAllGlobals());

  it("renders length_ticks at 44100 Hz into 2 channels", async () => {
    const buffer = await renderProject(demoProject, {});
    const context = lastContext();

    expect(context.numberOfChannels).toBe(2);
    expect(context.sampleRate).toBe(44100);
    expect(context.length).toBe(exportFrameCount(demoProject));
    expect(context.rendered).toBe(true);
    expect(buffer.length).toBe(exportFrameCount(demoProject));
  });

  it("feeds the shared master gain and the per-track mix", async () => {
    await renderProject(demoProject, {});
    const context = lastContext();
    const mix = trackMix(demoProject, {});

    expect(context.gains[0].gain.value).toBe(MASTER_GAIN);
    expect(trackGains(context).map((gain) => gain.gain.value).sort(byValue)).toEqual(
      Object.values(mix).sort(byValue),
    );
  });

  it("only renders the soloed track, at its mixed volume", async () => {
    const settings = {
      t_lead: { volume: 0.5, mute: true, solo: false },
      t_pad: { volume: 0.8, mute: false, solo: true },
      t_bass: { volume: 1, mute: false, solo: false },
    };
    await renderProject(demoProject, settings);
    const context = lastContext();
    const expected = buildSchedule(demoProject, {
      loop: false,
      trackSettings: settings,
    }).first.notes;

    const audible = trackGains(context);
    expect(audible).toHaveLength(1); // only the soloed pad gets a track gain
    expect(audible[0].gain.value).toBeCloseTo(trackMix(demoProject, settings).t_pad, 6);
    expect(context.oscillators).toHaveLength(expected.length);
    expect(expected.every((note) => note.trackId === "t_pad")).toBe(true);
  });

  it("schedules every first-pass note with one started and stopped oscillator", async () => {
    await renderProject(demoProject, {});
    const context = lastContext();
    const notes = buildSchedule(demoProject, { loop: false, trackSettings: {} }).first.notes;

    expect(context.oscillators).toHaveLength(notes.length);
    expect(context.oscillators.map((osc) => osc.starts[0]).sort(byValue)).toEqual(
      notes.map((note) => note.start).sort(byValue),
    );
    for (const osc of context.oscillators) {
      expect(osc.stops).toHaveLength(1);
      expect(osc.stops[0]).toBeGreaterThan(osc.starts[0]);
    }
  });
});

describe("exportProject", () => {
  beforeEach(stubOfflineAudio);
  afterEach(() => vi.unstubAllGlobals());

  it("packages the rendered wav, its manifest and the file names", async () => {
    const result = await exportProject(demoProject, {});
    const expected = buildManifest(demoProject);

    expect(result.wavFile).toBe("prj_demo_001.wav");
    expect(result.manifestFile).toBe("prj_demo_001.manifest.json");
    expect(String.fromCharCode(...result.wav.subarray(0, 4))).toBe("RIFF");
    expect(JSON.parse(result.manifestJson)).toEqual(result.manifest);
    expect(result.manifest).toEqual({ ...expected, created_at: result.manifest.created_at });
  });

  it("writes the smpl loop and the half-open manifest loop for a late window", async () => {
    const looped: ProjectView = { ...demoProject, loop: { start_tick: 1920, end_tick: 3840 } };
    const result = await exportProject(looped, {});
    const header = new DataView(result.wav.buffer);
    const smpl = 44 + header.getUint32(40, true);

    expect(String.fromCharCode(...result.wav.subarray(smpl, smpl + 4))).toBe("smpl");
    expect(header.getUint32(smpl + 8 + 44, true)).toBe(110250); // 2.5 s
    expect(header.getUint32(smpl + 8 + 48, true)).toBe(220499); // inclusive end of 5 s
    expect(result.manifest.loop).toEqual({
      start_seconds: 2.5,
      end_seconds: 5,
      start_sample: 110250,
      end_sample: 220500,
    });
  });

  it("omits smpl and the manifest loop for a linear project", async () => {
    const result = await exportProject(withoutLoop(demoProject), {});
    const header = new DataView(result.wav.buffer);

    expect(result.manifest.loop).toBeUndefined();
    expect(result.wav.length).toBe(44 + header.getUint32(40, true));
  });

  it("reports the rendered frames and schema version in the manifest", async () => {
    const result = await exportProject(demoProject, {});
    expect(result.manifest.frames).toBe(441000);
    expect(result.manifest.project_schema_version).toBe("1.0");
  });

  it.each([
    ["a reversed window", { start_tick: 3840, end_tick: 1920 }],
    ["a past-the-end window", { start_tick: 1920, end_tick: 9600 }],
    ["a negative start", { start_tick: -480, end_tick: 1920 }],
    ["an empty window", { start_tick: 1920, end_tick: 1920 }],
  ])("fails on %s without rendering or packaging", async (_label, loop) => {
    const broken: ProjectView = { ...demoProject, loop };
    await expect(exportProject(broken, {})).rejects.toThrow(
      /Invalid loop: start_tick\/end_tick must satisfy 0 <= start < end <= length_ticks\./,
    );
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });
});
