import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import { parseProject, type ProjectView } from "../project";
import type { ProjectRenderResult, SoundSourceSummary } from "../tauri";
import { MASTER_GAIN } from "./player";
import { buildSchedule, trackMix } from "./schedule";
import {
  MAX_EXPORT_SECONDS,
  buildAdaptiveManifest,
  buildManifest,
  encodeProjectWav,
  encodeStemWav,
  exportFileNames,
  exportFrameCount,
  exportProject,
  exportStems,
  loopSamples,
  projectDurationSeconds,
  renderProject,
  renderStem,
  stemDefaultVolume,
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

class FakeBufferSourceNode {
  buffer: FakeAudioBuffer | null = null;
  loop = false;
  connections: unknown[] = [];
  starts: number[] = [];
  stops: number[] = [];
  connect(target: unknown): void {
    this.connections.push(target);
  }
  disconnect(): void {}
  start(when = 0): void {
    this.starts.push(when);
  }
  stop(when = 0): void {
    this.stops.push(when);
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

class FakeOfflineAudioContext {
  static instances: FakeOfflineAudioContext[] = [];
  currentTime = 0;
  destination = {};
  gains: FakeGainNode[] = [];
  oscillators: FakeOscillatorNode[] = [];
  bufferSources: FakeBufferSourceNode[] = [];
  buffers: FakeAudioBuffer[] = [];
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

function stemVolumes(project: ProjectView): number[] {
  return buildAdaptiveManifest(project).stems.map((stem) => Number(stem.default_volume.toFixed(3)));
}

// Arrow consts (unlike hoisted function declarations) keep the demoProject narrowing.
const projectWithTrackCount = (count: number): ProjectView => {
  const [track] = demoProject.tracks;
  return {
    ...demoProject,
    tracks: Array.from({ length: count }, (_, index) => ({ ...track, id: `t_${index}` })),
  };
};

/** Demo with t_pad + t_bass merged into `stem_low`; t_lead stays ungrouped (contract §9.4). */
const groupedDemo = (): ProjectView => ({
  ...demoProject,
  adaptive: { stems: [{ id: "stem_low", name: "Low layer" }] },
  tracks: demoProject.tracks.map((track) =>
    track.id === "t_lead" ? track : { ...track, stem_id: "stem_low" },
  ),
});

/** Demo with t_pad using an external sound source (the other two stay synth_8bit). */
const externalProject = (): ProjectView => ({
  ...demoProject,
  tracks: demoProject.tracks.map((track) =>
    track.id === "t_pad"
      ? { ...track, instrument_ref: { source_id: "sf2_pad", preset: "warm" } }
      : track,
  ),
});

const groupedExternalProject = (): ProjectView => {
  const base = groupedDemo();
  return {
    ...base,
    tracks: base.tracks.map((track) =>
      track.id === "t_pad"
        ? { ...track, instrument_ref: { source_id: "sf2_pad", preset: "warm" } }
        : track,
    ),
  };
};

const EXTERNAL_PCM = new Int16Array([-32768, 0, 32767, 100]);

function renderResultWith(
  tracks: ProjectRenderResult["tracks"],
  overrides: Partial<ProjectRenderResult> = {},
): ProjectRenderResult {
  return {
    ok: true,
    sample_rate: 44100,
    channels: 1,
    encoding: "i16le",
    frames: 4,
    tracks,
    issues: [],
    ...overrides,
  };
}

function sourceSummary(
  id: string,
  commercialUse: string,
  overrides: Partial<SoundSourceSummary> = {},
): SoundSourceSummary {
  return {
    id,
    name: id,
    version: "1.0.0",
    builtin: false,
    type: "sf2",
    license_name: "CC0 1.0",
    license_url: "",
    license_attribution: "",
    commercial_use: commercialUse,
    tags: [],
    default_preset: "",
    import_group: "",
    presets: [],
    ...overrides,
  };
}

const segmentA = { id: "seg_a", name: "Theme A", start_tick: 0, end_tick: 3840, section_id: "sec_a" };
const segmentB = { id: "seg_b", name: "Theme A'", start_tick: 3840, end_tick: 7680, section_id: "sec_b" };
const parameterIntensity = { id: "param_intensity", name: "intensity", min: 0, max: 1, default: 0 };
const transitionAB = {
  id: "tr_a_b",
  from_segment_id: "seg_a",
  to_segment_id: "seg_b",
  kind: "crossfade",
  duration_ticks: 960,
};

const demoWithBlocks = (): ProjectView => ({
  ...demoProject,
  adaptive: {
    segments: [segmentA, segmentB],
    parameters: [parameterIntensity],
    transitions: [transitionAB],
  },
});

/** A project with `outputs` stems: one two-track group plus `outputs - 1` single tracks. */
const projectWithOutputStemCount = (outputs: number): ProjectView => {
  const [track] = demoProject.tracks;
  return {
    ...demoProject,
    adaptive: { stems: [{ id: "stem_group", name: "Group" }] },
    tracks: [
      { ...track, id: "t_group_a", stem_id: "stem_group" },
      { ...track, id: "t_group_b", stem_id: "stem_group" },
      ...Array.from({ length: outputs - 1 }, (_, index) => ({
        ...track,
        id: `t_solo_${index}`,
        stem_id: undefined,
      })),
    ],
  };
};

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

  it("renders each synth_8bit preset with its own oscillator waveform", async () => {
    const [track] = demoProject.tracks;
    const cases = [
      ["square_lead", "square"],
      ["triangle_bass", "triangle"],
      ["noise_perc", "sawtooth"],
    ] as const;
    for (const [preset, expected] of cases) {
      const project: ProjectView = {
        ...demoProject,
        tracks: [{ ...track, instrument_ref: { source_id: "synth_8bit", preset } }],
      };
      await renderProject(project, {});
      const context = lastContext();
      expect(context.oscillators.length).toBeGreaterThan(0);
      for (const osc of context.oscillators) expect(osc.type).toBe(expected);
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

describe("buildAdaptiveManifest", () => {
  it("describes one stem per track in project order", () => {
    const manifest = buildAdaptiveManifest(demoProject, { createdAt: "2026-12-08T12:00:00.000Z" });

    expect(manifest).toMatchObject({
      format: "bgm-tools-adaptive",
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
      loop: { start_seconds: 0, end_seconds: 10, start_sample: 0, end_sample: 441000 },
      created_at: "2026-12-08T12:00:00.000Z",
    });
    expect(manifest.stems.map((stem) => stem.id)).toEqual(["t_lead", "t_pad", "t_bass"]);
    expect(manifest.stems.map((stem) => stem.file)).toEqual([
      "prj_demo_001.stem.t_lead.wav",
      "prj_demo_001.stem.t_pad.wav",
      "prj_demo_001.stem.t_bass.wav",
    ]);
    expect(manifest.stems.map((stem) => stem.track_ids)).toEqual([["t_lead"], ["t_pad"], ["t_bass"]]);
    expect(manifest.stems.map((stem) => stem.name)).toEqual(["长笛", "弦乐铺底", "低音"]);
    expect(manifest.stems.map((stem) => stem.role)).toEqual(["melody", "pad", "bass"]);
  });

  it("merges tracks that share a stem_id into one grouped stem (contract §9.4)", () => {
    const manifest = buildAdaptiveManifest(groupedDemo(), {
      createdAt: "2026-12-08T12:00:00.000Z",
    });

    expect(manifest.format_version).toBe("1.1");
    expect(manifest.stems.map((stem) => stem.id)).toEqual(["stem_low", "t_lead"]);
    expect(manifest.stems.map((stem) => stem.file)).toEqual([
      "prj_demo_001.stem.stem_low.wav",
      "prj_demo_001.stem.t_lead.wav",
    ]);
    expect(manifest.stems.map((stem) => stem.name)).toEqual(["Low layer", "长笛"]);
    expect(manifest.stems.map((stem) => stem.role)).toEqual(["pad", "melody"]);
    expect(manifest.stems.map((stem) => stem.track_ids)).toEqual([
      ["t_pad", "t_bass"],
      ["t_lead"],
    ]);
    expect(manifest.stems[0].default_volume).toBe(1); // group gain is baked into the WAV
    expect(manifest.stems[1].default_volume).toBeCloseTo(0.794, 3); // -2 dB
  });

  it("stays format_version 1.0 when adaptive.stems exists but no track has a stem_id", () => {
    const manifest = buildAdaptiveManifest({
      ...demoProject,
      adaptive: { stems: [{ id: "stem_low", name: "Low layer" }] },
    });
    expect(manifest.format_version).toBe("1.0");
    expect(manifest.stems.map((stem) => stem.id)).toEqual(["t_lead", "t_pad", "t_bass"]);
  });

  it("skips declared stems with no member tracks without failing", () => {
    const manifest = buildAdaptiveManifest({
      ...groupedDemo(),
      adaptive: {
        stems: [
          { id: "stem_low", name: "Low layer" },
          { id: "stem_empty", name: "Empty" },
        ],
      },
    });
    expect(manifest.format_version).toBe("1.1");
    expect(manifest.stems.map((stem) => stem.id)).toEqual(["stem_low", "t_lead"]);
  });

  it("keeps grouped stem WAV length and smpl identical to ungrouped stems", async () => {
    stubOfflineAudio();
    try {
      const result = await exportStems(groupedDemo(), {});
      expect(result.stems).toHaveLength(2);
      for (const stem of result.stems) {
        expect(stem.wav.length).toBe(1764112);
        const header = new DataView(stem.wav.buffer);
        const smpl = 44 + header.getUint32(40, true);
        expect(String.fromCharCode(...stem.wav.subarray(smpl, smpl + 4))).toBe("smpl");
        expect(header.getUint32(smpl + 8 + 44, true)).toBe(0);
        expect(header.getUint32(smpl + 8 + 48, true)).toBe(440999);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("orders grouped stems by adaptive.stems, not by track order", () => {
    const project: ProjectView = {
      ...demoProject,
      adaptive: {
        stems: [
          { id: "stem_a", name: "A layer" },
          { id: "stem_b", name: "B layer" },
        ],
      },
      // t_lead belongs to stem_b and comes first in tracks; declaration order wins.
      tracks: demoProject.tracks.map((track) =>
        track.id === "t_lead"
          ? { ...track, stem_id: "stem_b" }
          : track.id === "t_pad"
            ? { ...track, stem_id: "stem_a" }
            : track,
      ),
    };

    const manifest = buildAdaptiveManifest(project);
    expect(manifest.stems.map((stem) => stem.id)).toEqual(["stem_a", "stem_b", "t_bass"]);
    expect(manifest.stems.map((stem) => stem.track_ids)).toEqual([
      ["t_pad"],
      ["t_lead"],
      ["t_bass"],
    ]);
  });

  it("converts each mixer gain to a 0–1 default volume", () => {
    const volumes = buildAdaptiveManifest(demoProject).stems.map((stem) => stem.default_volume);
    expect(volumes[0]).toBeCloseTo(0.794, 3); // -2 dB
    expect(volumes[1]).toBeCloseTo(0.398, 3); // -8 dB
    expect(volumes[2]).toBeCloseTo(0.631, 3); // -4 dB
  });

  it("defaults to 0 dB and clamps boosts for tracks without a mixer gain", () => {
    const [track] = demoProject.tracks;
    expect(stemDefaultVolume({ ...track, mixer: undefined })).toBe(1);
    expect(stemDefaultVolume({ ...track, mixer: { gain_db: 12 } })).toBe(1);
  });

  it("omits the loop when the project is linear", () => {
    expect(buildAdaptiveManifest(withoutLoop(demoProject)).loop).toBeUndefined();
  });

  it("uses the project fallback for an empty id", () => {
    const manifest = buildAdaptiveManifest({ ...demoProject, id: "" });
    expect(manifest.project_id).toBe("project");
    expect(manifest.stems[0].file).toBe("project.stem.t_lead.wav");
  });

  it("rejects a track id that does not fit a stem file name", () => {
    const broken: ProjectView = {
      ...demoProject,
      tracks: demoProject.tracks.map((track, index) =>
        index === 0 ? { ...track, id: "lead/长笛" } : track,
      ),
    };
    expect(() => buildAdaptiveManifest(broken)).toThrow(/Invalid track id/);
  });
});

describe("v1.2 adaptive blocks", () => {
  it("maps ticks to seconds in project order for segments, parameters and transitions", () => {
    const manifest = buildAdaptiveManifest(demoWithBlocks(), {
      createdAt: "2026-12-08T12:00:00.000Z",
    });

    expect(manifest.format_version).toBe("1.2");
    expect(manifest.segments).toEqual([
      {
        id: "seg_a",
        name: "Theme A",
        start_tick: 0,
        end_tick: 3840,
        start_seconds: 0,
        end_seconds: 5,
        section_id: "sec_a",
      },
      {
        id: "seg_b",
        name: "Theme A'",
        start_tick: 3840,
        end_tick: 7680,
        start_seconds: 5,
        end_seconds: 10,
        section_id: "sec_b",
      },
    ]);
    expect(manifest.parameters).toEqual([parameterIntensity]);
    expect(manifest.transitions).toEqual([
      {
        id: "tr_a_b",
        from_segment_id: "seg_a",
        to_segment_id: "seg_b",
        kind: "crossfade",
        duration_ticks: 960,
        duration_seconds: 1.25,
      },
    ]);
  });

  it("passes a dangling section_id through and omits a missing one without failing", () => {
    const manifest = buildAdaptiveManifest({
      ...demoProject,
      adaptive: {
        segments: [
          { id: "seg_x", name: "X", start_tick: 0, end_tick: 7680, section_id: "sec_missing" },
          { id: "seg_y", name: "Y", start_tick: 0, end_tick: 3840 },
        ],
      },
    });
    expect(manifest.segments?.[0].section_id).toBe("sec_missing");
    expect(manifest.segments?.[1]).not.toHaveProperty("section_id");
  });

  it.each([
    ["segments", { segments: [segmentA, segmentB] }],
    ["parameters", { parameters: [parameterIntensity] }],
    ["transitions", { segments: [segmentA], transitions: [{ ...transitionAB, to_segment_id: "seg_a" }] }],
    [
      "all three blocks",
      { segments: [segmentA, segmentB], parameters: [parameterIntensity], transitions: [transitionAB] },
    ],
  ])("bumps format_version to 1.2 for non-empty %s", (_label, adaptive) => {
    const manifest = buildAdaptiveManifest({ ...demoProject, adaptive });
    expect(manifest.format_version).toBe("1.2");
  });

  it("treats empty arrays as absent: no new fields and version stays 1.0", () => {
    const manifest = buildAdaptiveManifest({
      ...demoProject,
      adaptive: { segments: [], parameters: [], transitions: [] },
    });
    expect(manifest.format_version).toBe("1.0");
    expect(manifest).not.toHaveProperty("segments");
    expect(manifest).not.toHaveProperty("parameters");
    expect(manifest).not.toHaveProperty("transitions");
  });

  it("keeps 1.1 for grouped stems when the v1.2 blocks are empty", () => {
    const grouped = groupedDemo();
    const manifest = buildAdaptiveManifest({
      ...grouped,
      adaptive: { ...grouped.adaptive, segments: [], parameters: [], transitions: [] },
    });
    expect(manifest.format_version).toBe("1.1");
    expect(manifest).not.toHaveProperty("segments");
  });

  it("adds no new keys and keeps version 1.0 for a project without blocks", () => {
    const manifest = buildAdaptiveManifest(demoProject);
    expect(manifest.format_version).toBe("1.0");
    expect(Object.keys(manifest).sort()).toEqual(
      [
        "format",
        "format_version",
        "project_id",
        "project_schema_version",
        "title",
        "tempo",
        "ppq",
        "time_signature",
        "key",
        "length_seconds",
        "frames",
        "sample_rate",
        "channels",
        "bit_depth",
        "loop",
        "stems",
        "created_at",
      ].sort(),
    );
  });

  it("keeps every stem WAV byte-identical before and after adding blocks", async () => {
    stubOfflineAudio();
    try {
      const before = await exportStems(demoProject, {});
      const after = await exportStems(demoWithBlocks(), {});
      expect(after.stems.map((stem) => stem.file)).toEqual(before.stems.map((stem) => stem.file));
      after.stems.forEach((stem, index) => expect(stem.wav).toEqual(before.stems[index].wav));
      expect(after.manifest.format_version).toBe("1.2");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fails on a parser-marked invalid block before rendering", async () => {
    stubOfflineAudio();
    try {
      const broken = parseProject(JSON.stringify({ ...demo, adaptive: { segments: "nope" } })).project;
      if (!broken) throw new Error("demo fixture must parse");
      expect(broken.adaptive?.invalid).toBeTruthy();
      await expect(exportStems(broken, {})).rejects.toThrow(/adaptive\.segments must be an array/);
      expect(FakeOfflineAudioContext.instances).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  const failCases: Array<[string, ProjectView["adaptive"], RegExp]> = [
    ["a duplicate segment id", { segments: [segmentA, { ...segmentA, name: "dup" }] }, /Duplicate adaptive segment id/],
    ["an illegal segment id", { segments: [{ ...segmentA, id: "seg/a" }] }, /adaptive\.segments\[0\].*id must be/],
    ["an empty segment name", { segments: [{ ...segmentA, name: "" }] }, /name must be 1-120 characters/],
    [
      "an over-long segment name",
      { segments: [{ ...segmentA, name: "n".repeat(121) }] },
      /name must be 1-120 characters/,
    ],
    ["a segment past the song", { segments: [{ ...segmentA, end_tick: 99999 }] }, /start_tick < end_tick <= length_ticks/],
    [
      "an empty segment range",
      { segments: [{ ...segmentA, start_tick: 3840, end_tick: 3840 }] },
      /start_tick < end_tick <= length_ticks/,
    ],
    [
      "a non-finite parameter",
      { parameters: [{ ...parameterIntensity, max: Infinity }] },
      /min\/max\/default must be finite/,
    ],
    ["min above default", { parameters: [{ ...parameterIntensity, min: 1, default: 0 }] }, /min <= default <= max/],
    [
      "a dangling transition reference",
      { segments: [segmentA], transitions: [{ ...transitionAB, to_segment_id: "seg_missing" }] },
      /to_segment_id "seg_missing" does not match/,
    ],
    ["transitions without segments", { transitions: [transitionAB] }, /transitions requires adaptive\.segments/],
    [
      "an over-long transition kind",
      { segments: [segmentA], transitions: [{ ...transitionAB, to_segment_id: "seg_a", kind: "k".repeat(33) }] },
      /kind must be 1-32 characters/,
    ],
    [
      "a negative transition duration",
      { segments: [segmentA], transitions: [{ ...transitionAB, to_segment_id: "seg_a", duration_ticks: -1 }] },
      /duration_ticks must be a non-negative integer/,
    ],
    [
      "a non-integer transition duration",
      { segments: [segmentA], transitions: [{ ...transitionAB, to_segment_id: "seg_a", duration_ticks: 1.5 }] },
      /duration_ticks must be a non-negative integer/,
    ],
  ];
  it.each(failCases)("fails on %s before rendering", async (_label, adaptive, pattern) => {
    stubOfflineAudio();
    try {
      await expect(exportStems({ ...demoProject, adaptive }, {})).rejects.toThrow(pattern);
      expect(FakeOfflineAudioContext.instances).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("encodeStemWav", () => {
  it("writes the standard RIFF header, frames and smpl for a demo-sized stem", () => {
    const bytes = encodeStemWav(fakeBuffer(441000), demoProject);
    const header = new DataView(bytes.buffer);
    const smpl = 44 + header.getUint32(40, true);

    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe("RIFF");
    expect(header.getUint16(22, true)).toBe(2); // channels
    expect(header.getUint32(24, true)).toBe(44100); // sample rate
    expect(header.getUint16(34, true)).toBe(16); // bit depth
    expect(header.getUint32(40, true)).toBe(441000 * 4);
    expect(bytes.length).toBe(1764112); // 44 + data + 68 smpl
    expect(String.fromCharCode(...bytes.subarray(smpl, smpl + 4))).toBe("smpl");
    expect(header.getUint32(smpl + 8 + 44, true)).toBe(0); // inclusive start
    expect(header.getUint32(smpl + 8 + 48, true)).toBe(440999); // inclusive end
  });

  it("omits smpl for a linear project", () => {
    const bytes = encodeStemWav(fakeBuffer(441000), withoutLoop(demoProject));
    expect(bytes.length).toBe(1764044);
    expect(bytes.length).toBe(44 + new DataView(bytes.buffer).getUint32(40, true));
  });
});

describe("exportStems", () => {
  beforeEach(stubOfflineAudio);
  afterEach(() => vi.unstubAllGlobals());

  it("renders one 441000-frame stem per track in project order", async () => {
    const progress: Array<[number, number]> = [];
    const result = await exportStems(demoProject, {
      onProgress: (done, total) => progress.push([done, total]),
    });

    expect(result.manifestFile).toBe("prj_demo_001.adaptive.json");
    expect(result.stems.map((stem) => stem.file)).toEqual([
      "prj_demo_001.stem.t_lead.wav",
      "prj_demo_001.stem.t_pad.wav",
      "prj_demo_001.stem.t_bass.wav",
    ]);
    expect(FakeOfflineAudioContext.instances).toHaveLength(3);
    for (const context of FakeOfflineAudioContext.instances) {
      expect(context.length).toBe(441000);
      expect(context.numberOfChannels).toBe(2);
      expect(context.sampleRate).toBe(44100);
    }
    expect(result.manifest.stems.map((stem) => stem.id)).toEqual(["t_lead", "t_pad", "t_bass"]);
    expect(result.manifest.frames).toBe(441000);
    expect(JSON.parse(result.manifestJson)).toEqual(result.manifest);
    expect(progress).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });

  it("renders stems at unit track gain with only the shared master gain", async () => {
    await exportStems(demoProject, {});
    // mixer.gain_db must not be baked into the PCM; it travels in default_volume.
    const trackGainValues = FakeOfflineAudioContext.instances.map(
      (context) => trackGains(context)[0].gain.value,
    );
    expect(trackGainValues).toEqual([1, 1, 1]);
    for (const context of FakeOfflineAudioContext.instances) {
      expect(context.gains[0].gain.value).toBe(MASTER_GAIN);
    }
    expect(stemVolumes(demoProject)).toEqual([0.794, 0.398, 0.631]);
  });

  it("keeps unit track gain and master gain identical whatever the mixer gain_db", async () => {
    // -2 dB vs -8 dB projects: gain lives in default_volume, never in the graph.
    const quiet = demoProject.tracks[1]; // -8 dB
    await renderStem(demoProject, demoProject.tracks[0]); // -2 dB
    await renderStem(demoProject, quiet);

    const gains = FakeOfflineAudioContext.instances.map((context) => trackGains(context)[0].gain.value);
    expect(gains).toEqual([1, 1]);
    for (const context of FakeOfflineAudioContext.instances) {
      expect(context.gains[0].gain.value).toBe(MASTER_GAIN);
    }
    expect(stemDefaultVolume(demoProject.tracks[0])).toBeCloseTo(0.794, 3);
    expect(stemDefaultVolume(quiet)).toBeCloseTo(0.398, 3);
  });

  it("bakes grouped track gains and keeps unit gain for an ungrouped stem", async () => {
    const result = await exportStems(groupedDemo(), {});
    expect(FakeOfflineAudioContext.instances).toHaveLength(2);
    const [low, lead] = FakeOfflineAudioContext.instances;

    expect(result.stems.map((stem) => stem.file)).toEqual([
      "prj_demo_001.stem.stem_low.wav",
      "prj_demo_001.stem.t_lead.wav",
    ]);
    const lowGains = trackGains(low).map((gain) => gain.gain.value);
    expect(lowGains).toHaveLength(2);
    expect(lowGains[0]).toBeCloseTo(stemDefaultVolume(demoProject.tracks[1]), 6); // t_pad -8 dB
    expect(lowGains[1]).toBeCloseTo(stemDefaultVolume(demoProject.tracks[2]), 6); // t_bass -4 dB
    const leadGains = trackGains(lead);
    expect(leadGains).toHaveLength(1);
    expect(leadGains[0].gain.value).toBe(1); // ungrouped: gain stays in default_volume
    for (const context of [low, lead]) expect(context.gains[0].gain.value).toBe(MASTER_GAIN);
    // Both grouped tracks are scheduled into the same stem context.
    expect([low, lead].map((context) => context.oscillators.length)).toEqual([9, 5]);
    expect(result.manifest.format_version).toBe("1.1");
    expect(result.manifest.stems[0].default_volume).toBe(1);
    expect(result.manifest.stems[1].default_volume).toBeCloseTo(0.794, 3);
  });

  it("writes the half-open manifest loop and the inclusive smpl loop to every stem", async () => {
    const result = await exportStems(demoProject, {});

    expect(result.manifest.loop).toEqual({
      start_seconds: 0,
      end_seconds: 10,
      start_sample: 0,
      end_sample: 441000,
    });
    for (const stem of result.stems) {
      const header = new DataView(stem.wav.buffer);
      const smpl = 44 + header.getUint32(40, true);
      expect(String.fromCharCode(...stem.wav.subarray(smpl, smpl + 4))).toBe("smpl");
      expect(header.getUint32(smpl + 8 + 44, true)).toBe(0);
      expect(header.getUint32(smpl + 8 + 48, true)).toBe(440999);
      expect(stem.wav.length).toBe(1764112);
    }
  });

  it("ignores mute and solo: a muted track still gets a full stem", async () => {
    const mixed: ProjectView = {
      ...demoProject,
      tracks: demoProject.tracks.map((track) =>
        track.id === "t_lead"
          ? { ...track, mixer: { ...track.mixer, mute: true } }
          : track.id === "t_pad"
            ? { ...track, mixer: { ...track.mixer, solo: true } }
            : track,
      ),
    };
    const result = await exportStems(mixed, {});

    expect(result.stems).toHaveLength(3);
    expect(FakeOfflineAudioContext.instances.map((context) => context.oscillators.length)).toEqual([
      5, 4, 5,
    ]);
    expect(result.manifest.stems[0].default_volume).toBeCloseTo(0.794, 3);
  });

  it("omits smpl and the manifest loop for a linear project", async () => {
    const result = await exportStems(withoutLoop(demoProject), {});

    expect(result.manifest.loop).toBeUndefined();
    for (const stem of result.stems) expect(stem.wav.length).toBe(1764044);
  });

  it.each([
    ["a reversed window", { start_tick: 3840, end_tick: 1920 }],
    ["a past-the-end window", { start_tick: 1920, end_tick: 9600 }],
    ["a negative start", { start_tick: -480, end_tick: 1920 }],
    ["an empty window", { start_tick: 1920, end_tick: 1920 }],
  ])("fails on %s without rendering", async (_label, loop) => {
    await expect(exportStems({ ...demoProject, loop }, {})).rejects.toThrow(/Invalid loop/);
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it.each([
    ["a spaced id", "t lead"],
    ["a path separator", "t/lead"],
    ["an empty id", ""],
    ["an over-long id", "t".repeat(65)],
  ])("fails on %s without rendering", async (_label, id) => {
    const broken: ProjectView = {
      ...demoProject,
      tracks: demoProject.tracks.map((track) => (track.id === "t_lead" ? { ...track, id } : track)),
    };
    await expect(exportStems(broken, {})).rejects.toThrow(/Invalid track id/);
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it("fails on duplicate track ids without rendering", async () => {
    const duplicated: ProjectView = {
      ...demoProject,
      tracks: demoProject.tracks.map((track) =>
        track.id === "t_pad" ? { ...track, id: "t_lead" } : track,
      ),
    };
    await expect(exportStems(duplicated, {})).rejects.toThrow(/Duplicate track id/);
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it("fails on a dangling stem_id without rendering", async () => {
    const broken: ProjectView = {
      ...demoProject,
      adaptive: { stems: [{ id: "stem_low", name: "Low layer" }] },
      tracks: demoProject.tracks.map((track) =>
        track.id === "t_pad" ? { ...track, stem_id: "stem_missing" } : track,
      ),
    };
    await expect(exportStems(broken, {})).rejects.toThrow(
      /Dangling stem_id "stem_missing" on track "t_pad"/,
    );
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it("fails on duplicate adaptive stem ids without rendering", async () => {
    const broken: ProjectView = {
      ...demoProject,
      adaptive: {
        stems: [
          { id: "stem_low", name: "Low layer" },
          { id: "stem_low", name: "Low layer again" },
        ],
      },
    };
    await expect(exportStems(broken, {})).rejects.toThrow(/Duplicate adaptive stem id "stem_low"/);
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it("fails when an adaptive stem id collides with an ungrouped track id", async () => {
    const broken: ProjectView = {
      ...demoProject,
      adaptive: { stems: [{ id: "t_lead", name: "Lead layer" }] },
    };
    await expect(exportStems(broken, {})).rejects.toThrow(/Stem id "t_lead"/);
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it.each([
    ["an illegal character", "stem/bad"],
    ["an over-long id", "s".repeat(65)],
  ])("fails on %s stem_id without rendering", async (_label, stemId) => {
    const broken: ProjectView = {
      ...demoProject,
      adaptive: { stems: [{ id: stemId, name: "Bad layer" }] },
      tracks: demoProject.tracks.map((track) =>
        track.id === "t_pad" ? { ...track, stem_id: stemId } : track,
      ),
    };
    await expect(exportStems(broken, {})).rejects.toThrow(/Invalid stem id/);
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it.each([
    ["a path separator", "bad/id"],
    ["a space", "bad id"],
    ["an over-long id", "p".repeat(65)],
  ])("fails on project id %s without rendering", async (_label, id) => {
    await expect(exportStems({ ...demoProject, id }, {})).rejects.toThrow(/Invalid project id/);
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it("accepts a legal non-empty project id", async () => {
    const result = await exportStems({ ...demoProject, id: "prj_OK-2.1" }, {});
    expect(result.manifestFile).toBe("prj_OK-2.1.adaptive.json");
    expect(result.manifest.project_id).toBe("prj_OK-2.1");
  });

  it("fails on a project with no tracks without rendering", async () => {
    await expect(exportStems({ ...demoProject, tracks: [] }, {})).rejects.toThrow(
      /Project has no tracks; nothing to export as stems\./,
    );
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it("accepts exactly 32 stems", () => {
    const project = projectWithTrackCount(32);
    expect(() => buildAdaptiveManifest(project)).not.toThrow();
    expect(buildAdaptiveManifest(project).stems).toHaveLength(32);
  });

  it("counts output stems, not tracks, against the 32 cap", () => {
    // 33 tracks collapse to 32 outputs: one two-track group plus 31 single tracks.
    const project = projectWithOutputStemCount(32);
    const manifest = buildAdaptiveManifest(project);
    expect(manifest.stems).toHaveLength(32);
    expect(manifest.stems[0].track_ids).toEqual(["t_group_a", "t_group_b"]);
  });

  it("rejects 33 output stems without rendering", async () => {
    await expect(exportStems(projectWithOutputStemCount(33), {})).rejects.toThrow(
      /Too many output stems \(33\)/,
    );
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it("rejects 33 stems without rendering", async () => {
    await expect(exportStems(projectWithTrackCount(33), {})).rejects.toThrow(
      /Too many output stems \(33\)/,
    );
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it("fails on projects longer than the export cap without rendering", async () => {
    const long: ProjectView = { ...demoProject, tempo: 20, length_ticks: 192000 }; // 1200 s
    await expect(exportStems(long, {})).rejects.toThrow(/capped/);
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });
});

describe("v1.3 layers", () => {
  const layerBase = { id: "layer_base", name: "base" };
  const layerSparse = { id: "layer_sparse", name: "sparse" };
  const layerIntense = { id: "layer_intense", name: "intense" };

  const withLayers = (
    base: ProjectView,
    layers: Array<{ id: string; name: string }>,
    layerByTrack: Record<string, string>,
  ): ProjectView => ({
    ...base,
    adaptive: { ...base.adaptive, layers },
    tracks: base.tracks.map((track) =>
      layerByTrack[track.id] !== undefined
        ? { ...track, layer_id: layerByTrack[track.id] }
        : track,
    ),
  });

  it("outputs layers in adaptive.layers order with track_ids in tracks order", () => {
    const manifest = buildAdaptiveManifest(
      withLayers(demoProject, [layerBase, layerSparse, layerIntense], {
        t_pad: "layer_base",
        t_bass: "layer_base",
        t_lead: "layer_intense",
      }),
    );

    expect(manifest.format_version).toBe("1.3");
    expect(manifest.layers).toEqual([
      { id: "layer_base", name: "base", track_ids: ["t_pad", "t_bass"] },
      { id: "layer_intense", name: "intense", track_ids: ["t_lead"] },
    ]);
    expect(manifest.stems.map((stem) => stem.id)).toEqual(["t_lead", "t_pad", "t_bass"]);
  });

  it("omits layers and keeps 1.0/1.1/1.2 for missing, empty or all-empty layers", () => {
    const cases: Array<[ProjectView, "1.0" | "1.1" | "1.2"]> = [
      [demoProject, "1.0"],
      [{ ...demoProject, adaptive: { layers: [] } }, "1.0"],
      [withLayers(demoProject, [layerBase], {}), "1.0"],
      [withLayers(groupedDemo(), [], {}), "1.1"],
      [withLayers(groupedDemo(), [layerBase], {}), "1.1"],
      [withLayers(demoWithBlocks(), [], {}), "1.2"],
      [withLayers(demoWithBlocks(), [layerBase], {}), "1.2"],
    ];
    for (const [project, version] of cases) {
      const manifest = buildAdaptiveManifest(project);
      expect(manifest.format_version).toBe(version);
      expect(manifest).not.toHaveProperty("layers");
      expect(JSON.stringify(manifest)).not.toContain('"layers"');
    }
  });

  it("uses format_version 1.3 over v1.2 blocks and grouped stems", () => {
    const assignments = { t_pad: "layer_base", t_lead: "layer_intense" };
    const layers = [layerBase, layerIntense];
    expect(
      buildAdaptiveManifest(withLayers(demoWithBlocks(), layers, assignments)).format_version,
    ).toBe("1.3");
    expect(
      buildAdaptiveManifest(withLayers(groupedDemo(), layers, assignments)).format_version,
    ).toBe("1.3");
    const groupedWithBlocks: ProjectView = {
      ...groupedDemo(),
      adaptive: { ...demoWithBlocks().adaptive, ...groupedDemo().adaptive },
    };
    const manifest = buildAdaptiveManifest(withLayers(groupedWithBlocks, layers, assignments));
    expect(manifest.format_version).toBe("1.3");
    expect(manifest.segments).toHaveLength(2);
    expect(manifest.stems.map((stem) => stem.id)).toEqual(["stem_low", "t_lead"]);
  });

  it("keeps stem_id grouping and layer_id independent", () => {
    const manifest = buildAdaptiveManifest(
      withLayers(groupedDemo(), [layerBase, layerIntense], {
        t_pad: "layer_base",
        t_bass: "layer_base",
        t_lead: "layer_intense",
      }),
    );

    expect(manifest.format_version).toBe("1.3");
    expect(manifest.stems.map((stem) => [stem.id, stem.track_ids])).toEqual([
      ["stem_low", ["t_pad", "t_bass"]],
      ["t_lead", ["t_lead"]],
    ]);
    expect(manifest.stems[0].default_volume).toBe(1);
    expect(manifest.layers).toEqual([
      { id: "layer_base", name: "base", track_ids: ["t_pad", "t_bass"] },
      { id: "layer_intense", name: "intense", track_ids: ["t_lead"] },
    ]);
  });

  it("leaves stems, frames, loop, v1.2 blocks and WAV bytes unchanged when layers are added", async () => {
    stubOfflineAudio();
    try {
      const base = demoWithBlocks();
      const layered = withLayers(base, [layerBase, layerSparse], { t_pad: "layer_base" });
      const createdAt = "2026-12-08T12:00:00.000Z";
      const beforeManifest = buildAdaptiveManifest(base, { createdAt });
      const afterManifest = buildAdaptiveManifest(layered, { createdAt });

      expect(afterManifest.layers).toEqual([
        { id: "layer_base", name: "base", track_ids: ["t_pad"] },
      ]);
      expect(afterManifest.format_version).toBe("1.3");
      const { format_version: _beforeVersion, ...beforeRest } = beforeManifest;
      const { format_version: _afterVersion, layers: _layers, ...afterRest } = afterManifest;
      expect(afterRest).toEqual(beforeRest);
      expect(afterManifest.stems).toEqual(beforeManifest.stems);
      expect(afterManifest.frames).toBe(beforeManifest.frames);
      expect(afterManifest.loop).toEqual(beforeManifest.loop);

      const before = await exportStems(base, {});
      const after = await exportStems(layered, {});
      expect(after.stems.map((stem) => stem.file)).toEqual(before.stems.map((stem) => stem.file));
      after.stems.forEach((stem, index) => expect(stem.wav).toEqual(before.stems[index].wav));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("matches the v1.2 manifest and WAV bytes when no layer has tracks", async () => {
    stubOfflineAudio();
    try {
      const cases: Array<[ProjectView, "1.0" | "1.1" | "1.2"]> = [
        [demoProject, "1.0"],
        [groupedDemo(), "1.1"],
        [demoWithBlocks(), "1.2"],
      ];
      const createdAt = "2026-12-08T12:00:00.000Z";
      for (const [base, version] of cases) {
        const withEmptyLayers = withLayers(base, [layerBase, layerSparse], {});
        const beforeManifest = buildAdaptiveManifest(base, { createdAt });
        const afterManifest = buildAdaptiveManifest(withEmptyLayers, { createdAt });
        expect(afterManifest).toEqual(beforeManifest);
        expect(afterManifest.format_version).toBe(version);
        expect(afterManifest).not.toHaveProperty("layers");
        expect(JSON.stringify(afterManifest)).not.toContain('"layers"');

        const before = await exportStems(base, {});
        const after = await exportStems(withEmptyLayers, {});
        expect(after.stems.map((stem) => stem.file)).toEqual(
          before.stems.map((stem) => stem.file),
        );
        after.stems.forEach((stem, index) => expect(stem.wav).toEqual(before.stems[index].wav));
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ["a non-array block", { layers: "nope" }, /adaptive\.layers must be an array/],
    ["a non-object entry", { layers: [null] }, /adaptive\.layers\[0\] must be an object/],
    ["a missing id", { layers: [{ name: "base" }] }, /adaptive\.layers\[0\]: "id" must be a string/],
    [
      "a missing name",
      { layers: [{ id: "layer_base" }] },
      /adaptive\.layers\[0\] \(id "layer_base"\): "name" must be a string/,
    ],
  ])("fails before rendering on %s parsed from malformed JSON", async (_label, adaptive, pattern) => {
    stubOfflineAudio();
    try {
      const parsed = parseProject(JSON.stringify({ ...demo, adaptive })).project;
      if (!parsed) throw new Error("demo fixture must parse");
      expect(parsed.adaptive?.invalid).toMatch(pattern);
      await expect(exportStems(parsed, {})).rejects.toThrow(pattern);
      expect(FakeOfflineAudioContext.instances).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fails before rendering on a non-string track.layer_id", async () => {
    stubOfflineAudio();
    try {
      const parsed = parseProject(
        JSON.stringify({
          ...demo,
          adaptive: { layers: [layerBase] },
          tracks: demo.tracks.map((track, index) =>
            index === 0 ? { ...track, layer_id: 42 } : track,
          ),
        }),
      ).project;
      if (!parsed) throw new Error("demo fixture must parse");
      expect(parsed.adaptive?.invalid).toMatch(/"layer_id" must be a string/);
      await expect(exportStems(parsed, {})).rejects.toThrow(
        /tracks\[0\] \(id "t_lead"\): "layer_id" must be a string/,
      );
      expect(FakeOfflineAudioContext.instances).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("fails before rendering on a non-string layer_id in an unvalidated view", async () => {
    stubOfflineAudio();
    try {
      const broken: ProjectView = {
        ...demoProject,
        adaptive: { layers: [layerBase] },
        tracks: demoProject.tracks.map((track, index) =>
          index === 0 ? { ...track, layer_id: 42 as unknown as string } : track,
        ),
      };
      await expect(exportStems(broken, {})).rejects.toThrow(
        /tracks\[0\] \(id "t_lead"\): "layer_id" must be a string/,
      );
      expect(FakeOfflineAudioContext.instances).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    ["a dangling layer_id", [layerBase], "layer_missing", /Dangling layer_id "layer_missing" on track "t_pad"/],
    ["no adaptive.layers", undefined, "layer_base", /Dangling layer_id "layer_base" on track "t_pad"/],
  ])(
    "fails before rendering on %s",
    async (_label, layers, layerId, pattern) => {
      stubOfflineAudio();
      try {
        const project: ProjectView = {
          ...demoProject,
          adaptive: layers ? { layers } : undefined,
          tracks: demoProject.tracks.map((track) =>
            track.id === "t_pad" ? { ...track, layer_id: layerId } : track,
          ),
        };
        await expect(exportStems(project, {})).rejects.toThrow(pattern);
        expect(FakeOfflineAudioContext.instances).toHaveLength(0);
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it.each([
    ["an illegal id", { layers: [{ ...layerBase, id: "layer/base" }] }, /adaptive\.layers\[0\].*id must be 1-64/],
    ["an over-long id", { layers: [{ ...layerBase, id: "l".repeat(65) }] }, /adaptive\.layers\[0\].*id must be 1-64/],
    ["a duplicate id", { layers: [layerBase, { ...layerBase, name: "dup" }] }, /Duplicate adaptive layer id "layer_base"/],
    ["an empty name", { layers: [{ ...layerBase, name: "" }] }, /name must be 1-120 characters/],
    ["an over-long name", { layers: [{ ...layerBase, name: "n".repeat(121) }] }, /name must be 1-120 characters/],
  ])("fails before rendering on an empty layer with %s", async (_label, adaptive, pattern) => {
    stubOfflineAudio();
    try {
      await expect(exportStems({ ...demoProject, adaptive }, {})).rejects.toThrow(pattern);
      expect(FakeOfflineAudioContext.instances).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("external sound source rendering", () => {
  beforeEach(stubOfflineAudio);
  afterEach(() => vi.unstubAllGlobals());

  it("renders external tracks from buffers without scheduling their oscillators", async () => {
    const project = externalProject();
    const pcm = new Int16Array([-32768, 0, 32767]);
    await renderProject(project, {}, new Map([["t_pad", pcm]]));
    const context = lastContext();
    const notes = buildSchedule(project, { loop: false, trackSettings: {} }).first.notes;

    expect(context.gains[0].gain.value).toBe(MASTER_GAIN);
    expect(context.bufferSources).toHaveLength(1);
    const source = context.bufferSources[0];
    expect(source.starts).toEqual([0]);
    expect(source.buffer).toBe(context.buffers[0]);
    expect(source.buffer?.numberOfChannels).toBe(1);
    expect(source.buffer?.sampleRate).toBe(44100);
    expect(source.buffer?.length).toBe(3);
    expect(Array.from(source.buffer!.getChannelData())).toEqual([-1, 0, 1]);
    expect(context.oscillators).toHaveLength(
      notes.filter((note) => note.trackId !== "t_pad").length,
    );
    const destination = source.connections[0] as FakeGainNode;
    expect(destination).toBeInstanceOf(FakeGainNode);
    expect(destination.gain.value).toBeCloseTo(trackMix(project, {}).t_pad, 6);
  });

  it("applies the session mix to external track gains", async () => {
    const project = externalProject();
    const settings = {
      t_pad: { volume: 0.25, mute: false, solo: false },
    };
    await renderProject(project, settings, new Map([["t_pad", EXTERNAL_PCM]]));
    const context = lastContext();
    const destination = context.bufferSources[0].connections[0] as FakeGainNode;
    expect(destination.gain.value).toBeCloseTo(0.25, 6);
  });

  it("keeps null external tracks silent and skips their oscillators", async () => {
    const project = externalProject();
    await renderProject(project, {}, new Map([["t_pad", null]]));
    const context = lastContext();
    const notes = buildSchedule(project, { loop: false, trackSettings: {} }).first.notes;
    expect(context.bufferSources).toHaveLength(0);
    expect(context.oscillators).toHaveLength(
      notes.filter((note) => note.trackId !== "t_pad").length,
    );
  });

  it("keeps browser-placeholder oscillators when no external map is passed", async () => {
    const project = externalProject();
    await renderProject(project, {});
    const context = lastContext();
    const notes = buildSchedule(project, { loop: false, trackSettings: {} }).first.notes;
    expect(context.bufferSources).toHaveLength(0);
    expect(context.oscillators).toHaveLength(notes.length);
  });

  it("adds warnings on success in browser mode and leaves browser audio unchanged", async () => {
    const result = await exportProject(externalProject(), {});
    expect(result.warnings).toEqual([]);
    const context = lastContext();
    const notes = buildSchedule(externalProject(), { loop: false, trackSettings: {} }).first.notes;
    expect(context.bufferSources).toHaveLength(0);
    expect(context.oscillators).toHaveLength(notes.length);
  });

  it("renders desktop external WAV export from PCM with no warnings on success", async () => {
    const project = externalProject();
    const result = await exportProject(project, {}, {
      desktop: true,
      sources: [sourceSummary("sf2_pad", "allowed")],
      renderResult: renderResultWith([
        { track_id: "t_pad", ok: true, pcm: EXTERNAL_PCM, issues: [] },
      ]),
    });
    expect(result.warnings).toEqual([]);
    const context = lastContext();
    expect(context.bufferSources).toHaveLength(1);
    expect(context.bufferSources[0].starts).toEqual([0]);
    const notes = buildSchedule(project, { loop: false, trackSettings: {} }).first.notes;
    expect(context.oscillators).toHaveLength(
      notes.filter((note) => note.trackId !== "t_pad").length,
    );
  });

  it("silences a failed external track and reports W_INSTRUMENT_UNRESOLVED", async () => {
    const project = externalProject();
    const result = await exportProject(project, {}, {
      desktop: true,
      sources: [],
      renderResult: renderResultWith([
        {
          track_id: "t_pad",
          ok: false,
          pcm: null,
          issues: [
            { code: "E_SOURCE_NOT_FOUND", path: "", message: "sound source 'sf2_pad' is not installed" },
          ],
        },
      ]),
    });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatchObject({
      code: "W_INSTRUMENT_UNRESOLVED",
      path: "/tracks/1/instrument_ref",
    });
    expect(result.warnings[0].message).toContain("t_pad");
    expect(result.warnings[0].message).toContain("E_SOURCE_NOT_FOUND");
    const context = lastContext();
    expect(context.bufferSources).toHaveLength(0);
    const notes = buildSchedule(project, { loop: false, trackSettings: {} }).first.notes;
    expect(context.oscillators).toHaveLength(
      notes.filter((note) => note.trackId !== "t_pad").length,
    );
  });

  it.each(["unknown", "not_allowed"])(
    "still exports when an installed source has commercial_use %s, with no license warnings",
    async (commercialUse) => {
      const project = externalProject();
      const result = await exportProject(project, {}, {
        desktop: true,
        sources: [sourceSummary("sf2_pad", commercialUse)],
        renderResult: renderResultWith([
          { track_id: "t_pad", ok: true, pcm: EXTERNAL_PCM, issues: [] },
        ]),
      });
      expect(result.warnings).toEqual([]);
      expect(result.warnings.some((issue) => issue.code.includes("LICENSE"))).toBe(false);
      const pad = result.credits.sources.find((entry) => entry.source_id === "sf2_pad");
      expect(pad?.commercial_use).toBe(commercialUse);
      const context = lastContext();
      expect(context.bufferSources).toHaveLength(1);
      expect(context.bufferSources[0].starts).toEqual([0]);
    },
  );

  it("rejects a failed render container with a readable error and no render", async () => {
    const project = externalProject();
    await expect(
      exportProject(project, {}, {
        desktop: true,
        sources: [],
        renderResult: renderResultWith([], {
          ok: false,
          frames: 0,
          issues: [
            { code: "E_RENDER_FAILED", path: "", message: "project is capped at 10 minutes" },
          ],
        }),
      }),
    ).rejects.toThrow(/E_RENDER_FAILED.*project is capped at 10 minutes/);
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it("renders ungrouped external stems at unit gain and skips their oscillators", async () => {
    const project = externalProject();
    const result = await exportStems(project, {
      desktop: true,
      sources: [sourceSummary("sf2_pad", "allowed")],
      renderResult: renderResultWith([
        { track_id: "t_pad", ok: true, pcm: EXTERNAL_PCM, issues: [] },
      ]),
    });
    expect(result.warnings).toEqual([]);
    expect(FakeOfflineAudioContext.instances).toHaveLength(3);
    const externalContext = FakeOfflineAudioContext.instances[1];
    expect(trackGains(externalContext)[0].gain.value).toBe(1);
    expect(externalContext.bufferSources).toHaveLength(1);
    expect(externalContext.bufferSources[0].starts).toEqual([0]);
    expect(externalContext.bufferSources[0].connections[0]).toBe(trackGains(externalContext)[0]);
    expect(externalContext.oscillators).toHaveLength(0);
    const synthContext = FakeOfflineAudioContext.instances[0];
    expect(synthContext.bufferSources).toHaveLength(0);
    expect(synthContext.oscillators.length).toBeGreaterThan(0);
  });

  it("bakes grouped stem volume into external track gains", async () => {
    const project = groupedExternalProject();
    await exportStems(project, {
      desktop: true,
      sources: [sourceSummary("sf2_pad", "allowed")],
      renderResult: renderResultWith([
        { track_id: "t_pad", ok: true, pcm: EXTERNAL_PCM, issues: [] },
      ]),
    });
    const low = FakeOfflineAudioContext.instances[0];
    const destination = low.bufferSources[0].connections[0] as FakeGainNode;
    expect(low.bufferSources).toHaveLength(1);
    expect(destination.gain.value).toBeCloseTo(stemDefaultVolume(demoProject.tracks[1]), 6);
    expect(trackGains(low)).toContain(destination);
    expect(low.oscillators).toHaveLength(
      buildSchedule(project, { loop: false, trackSettings: {} }).first.notes.filter(
        (note) => note.trackId === "t_bass",
      ).length,
    );
  });

  it("reports stem warnings for a failed external track", async () => {
    const project = externalProject();
    const result = await exportStems(project, {
      desktop: true,
      sources: [],
      renderResult: renderResultWith([
        {
          track_id: "t_pad",
          ok: false,
          pcm: null,
          issues: [{ code: "E_LOAD_FAILED", path: "", message: "source missing" }],
        },
      ]),
    });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].code).toBe("W_INSTRUMENT_UNRESOLVED");
    const externalContext = FakeOfflineAudioContext.instances[1];
    expect(externalContext.bufferSources).toHaveLength(0);
    expect(externalContext.oscillators).toHaveLength(0);
  });

  it("still exports stems when commercial_use is not_allowed, recording it in credits", async () => {
    const project = externalProject();
    const result = await exportStems(project, {
      desktop: true,
      sources: [sourceSummary("sf2_pad", "not_allowed")],
      renderResult: renderResultWith([
        { track_id: "t_pad", ok: true, pcm: EXTERNAL_PCM, issues: [] },
      ]),
    });
    expect(result.warnings).toEqual([]);
    expect(result.warnings.some((issue) => issue.code.includes("LICENSE"))).toBe(false);
    const pad = result.credits.sources.find((entry) => entry.source_id === "sf2_pad");
    expect(pad?.commercial_use).toBe("not_allowed");
    expect(result.stems.length).toBeGreaterThan(0);
  });
});

describe("credits manifest export integration", () => {
  beforeEach(stubOfflineAudio);
  afterEach(() => vi.unstubAllGlobals());

  it("returns credits alongside the WAV export with a shared timestamp", async () => {
    const result = await exportProject(demoProject, {});

    expect(result.creditsFile).toBe("prj_demo_001.credits.json");
    expect(result.credits).toEqual({
      format: "bgm-tools-credits",
      format_version: "1.0",
      project_id: "prj_demo_001",
      project_schema_version: "1.0",
      title: "Village Theme (demo)",
      created_at: result.manifest.created_at,
      sources: [
        {
          source_id: "synth_8bit",
          name: "Built-in 8-bit Synth",
          version: "0.1.0",
          license_name: "Project license (TBD)",
          license_url: "",
          license_attribution: "",
          commercial_use: "allowed",
          track_ids: ["t_lead", "t_pad", "t_bass"],
        },
      ],
    });
    expect(result.credits.created_at).toBe(result.manifest.created_at);
    expect(JSON.parse(result.creditsJson)).toEqual(result.credits);
  });

  it("returns credits alongside the adaptive export with a shared timestamp", async () => {
    const result = await exportStems(demoProject, {});

    expect(result.creditsFile).toBe("prj_demo_001.credits.json");
    expect(result.credits.created_at).toBe(result.manifest.created_at);
    expect(JSON.parse(result.creditsJson)).toEqual(result.credits);
    expect(result.credits.sources[0].track_ids).toEqual(["t_lead", "t_pad", "t_bass"]);
    expect(result.stems.map((stem) => stem.file)).toEqual([
      "prj_demo_001.stem.t_lead.wav",
      "prj_demo_001.stem.t_pad.wav",
      "prj_demo_001.stem.t_bass.wav",
    ]);
  });

  it("uses the project fallback for an empty project id in both exports", async () => {
    const project: ProjectView = { ...demoProject, id: "" };
    const wav = await exportProject(project, {});
    expect(wav.manifest.project_id).toBe("project");
    expect(wav.credits.project_id).toBe("project");
    expect(wav.creditsFile).toBe("project.credits.json");

    const stems = await exportStems(project, {});
    expect(stems.manifest.project_id).toBe("project");
    expect(stems.credits.project_id).toBe("project");
    expect(stems.creditsFile).toBe("project.credits.json");
  });

  it("keeps the built-in synth credit fallback in browser mode", async () => {
    const result = await exportProject(demoProject, {}, { desktop: false });
    expect(result.credits.sources).toHaveLength(1);
    expect(result.credits.sources[0].commercial_use).toBe("allowed");
    expect(result.credits.sources[0].name).toBe("Built-in 8-bit Synth");
  });

  it("keeps the built-in synth credit fallback on desktop with built-in tracks only", async () => {
    // No injected sources: a desktop export with only synth tracks must not need listSoundSources().
    const result = await exportProject(demoProject, {}, { desktop: true });
    expect(result.credits.sources[0].name).toBe("Built-in 8-bit Synth");
    expect(result.credits.sources[0].commercial_use).toBe("allowed");
  });

  it("uses injected summaries for credits in desktop external exports", async () => {
    const result = await exportProject(externalProject(), {}, {
      desktop: true,
      sources: [
        sourceSummary("sf2_pad", "allowed", {
          name: "Example Pad",
          version: "1.2.0",
          license_url: "https://example.test/license",
          license_attribution: "Example Pack",
        }),
      ],
      renderResult: renderResultWith([
        { track_id: "t_pad", ok: true, pcm: EXTERNAL_PCM, issues: [] },
      ]),
    });
    expect(result.credits.sources).toEqual([
      {
        source_id: "sf2_pad",
        name: "Example Pad",
        version: "1.2.0",
        license_name: "CC0 1.0",
        license_url: "https://example.test/license",
        license_attribution: "Example Pack",
        commercial_use: "allowed",
        track_ids: ["t_pad"],
      },
      {
        source_id: "synth_8bit",
        name: "Built-in 8-bit Synth",
        version: "0.1.0",
        license_name: "Project license (TBD)",
        license_url: "",
        license_attribution: "",
        commercial_use: "allowed",
        track_ids: ["t_lead", "t_bass"],
      },
    ]);
  });

  it("uses injected summaries for credits even when only built-in tracks are present", async () => {
    const result = await exportStems(demoProject, {
      desktop: true,
      sources: [sourceSummary("synth_8bit", "allowed", { name: "Custom Synth", version: "2.0" })],
    });
    expect(result.credits.sources[0].name).toBe("Custom Synth");
    expect(result.credits.sources[0].version).toBe("2.0");
  });

  it("uses the fallback credits for browser external exports", async () => {
    const result = await exportProject(externalProject(), {}, { desktop: false });
    expect(result.credits.sources.map((source) => source.source_id)).toEqual([
      "sf2_pad",
      "synth_8bit",
    ]);
    const missing = result.credits.sources[0];
    expect(missing).toMatchObject({
      source_id: "sf2_pad",
      name: "sf2_pad",
      version: "",
      license_name: "",
      license_url: "",
      license_attribution: "",
      commercial_use: "unknown",
      track_ids: ["t_pad"],
    });
  });

  it("lists an unresolved external source with fallback credits and keeps warnings", async () => {
    const result = await exportProject(externalProject(), {}, {
      desktop: true,
      sources: [],
      renderResult: renderResultWith([
        {
          track_id: "t_pad",
          ok: false,
          pcm: null,
          issues: [
            { code: "E_SOURCE_NOT_FOUND", path: "", message: "sound source 'sf2_pad' is not installed" },
          ],
        },
      ]),
    });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].code).toBe("W_INSTRUMENT_UNRESOLVED");
    expect(result.credits.sources[0]).toMatchObject({
      source_id: "sf2_pad",
      name: "sf2_pad",
      commercial_use: "unknown",
      track_ids: ["t_pad"],
    });
  });

  it("keeps the resolved summary credits when a track fails to render", async () => {
    const result = await exportStems(externalProject(), {
      desktop: true,
      sources: [
        sourceSummary("sf2_pad", "allowed", {
          name: "Example Pad",
          license_name: "CC0 1.0",
          commercial_use: "allowed",
        }),
      ],
      renderResult: renderResultWith([
        {
          track_id: "t_pad",
          ok: false,
          pcm: null,
          issues: [{ code: "E_LOAD_FAILED", path: "", message: "source missing" }],
        },
      ]),
    });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].code).toBe("W_INSTRUMENT_UNRESOLVED");
    expect(result.credits.created_at).toBe(result.manifest.created_at);
    const source = result.credits.sources.find((entry) => entry.source_id === "sf2_pad");
    expect(source).toMatchObject({
      name: "Example Pad",
      license_name: "CC0 1.0",
      commercial_use: "allowed",
      track_ids: ["t_pad"],
    });
  });

  it("returns credits when commercial_use is unknown and warnings stay empty", async () => {
    const result = await exportStems(externalProject(), {
      desktop: true,
      sources: [sourceSummary("sf2_pad", "unknown")],
      renderResult: renderResultWith([
        { track_id: "t_pad", ok: true, pcm: EXTERNAL_PCM, issues: [] },
      ]),
    });
    expect(result.warnings).toEqual([]);
    expect(result.credits.sources.find((entry) => entry.source_id === "sf2_pad")).toMatchObject({
      source_id: "sf2_pad",
      commercial_use: "unknown",
    });
  });

  it("throws without returning credits on validation failure", async () => {
    await expect(
      exportProject({ ...demoProject, loop: { start_tick: 3840, end_tick: 1920 } }, {}),
    ).rejects.toThrow(/Invalid loop/);
    await expect(exportStems({ ...demoProject, tracks: [] }, {})).rejects.toThrow(
      /Project has no tracks/,
    );
  });
});
