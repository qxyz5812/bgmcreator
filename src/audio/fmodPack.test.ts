import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import { parseProject, type ProjectView } from "../project";
import type { ProjectRenderResult, SoundSourceSummary } from "../tauri";
import { exportMidi, exportStems, buildAdaptiveManifest } from "./export";
import {
  buildFmodReadme,
  exportFileMime,
  exportFmodPack,
} from "./fmodPack";

const demoProject = parseProject(JSON.stringify(demo)).project;
if (!demoProject) throw new Error("demo fixture must parse");

const TEXT_DECODER = new TextDecoder();

function withoutLoop(project: ProjectView): ProjectView {
  return { ...project, loop: undefined };
}

class FakeParam {
  value = 0;
  setValueAtTime(): void {}
  linearRampToValueAtTime(): void {}
  setTargetAtTime(): void {}
}

class FakeGainNode {
  gain = new FakeParam();
  connect(): void {}
  disconnect(): void {}
}

class FakeOscillatorNode {
  type = "sine";
  frequency = new FakeParam();
  connect(): void {}
  disconnect(): void {}
  start(): void {}
  stop(): void {}
}

class FakeBufferSourceNode {
  buffer: FakeAudioBuffer | null = null;
  loop = false;
  connect(): void {}
  disconnect(): void {}
  start(): void {}
  stop(): void {}
}

class FakeAudioBuffer {
  private readonly data: Float32Array;

  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {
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
    return new FakeGainNode();
  }

  createOscillator(): FakeOscillatorNode {
    return new FakeOscillatorNode();
  }

  createBuffer(channels: number, length: number, sampleRate: number): FakeAudioBuffer {
    return new FakeAudioBuffer(channels, length, sampleRate);
  }

  createBufferSource(): FakeBufferSourceNode {
    return new FakeBufferSourceNode();
  }

  startRendering(): Promise<AudioBuffer> {
    return Promise.resolve(
      new FakeAudioBuffer(this.numberOfChannels, this.length, this.sampleRate) as unknown as AudioBuffer,
    );
  }
}

function stubOfflineAudio(): void {
  FakeOfflineAudioContext.instances = [];
  vi.stubGlobal("OfflineAudioContext", FakeOfflineAudioContext);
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

const EXTERNAL_PCM = new Int16Array([-32768, 0, 32767, 100]);

function renderResultWith(
  tracks: ProjectRenderResult["tracks"],
): ProjectRenderResult {
  return {
    ok: true,
    sample_rate: 44100,
    channels: 1,
    encoding: "i16le",
    frames: 4,
    tracks,
    issues: [],
  };
}

const externalProject = (): ProjectView => ({
  ...demoProject,
  tracks: demoProject.tracks.map((track) =>
    track.id === "t_pad"
      ? { ...track, instrument_ref: { source_id: "sf2_pad", preset: "warm" } }
      : track,
  ),
});

const DEMO_README = `BGM Tools FMOD-ready pack
=========================

Project: Village Theme (demo)
Project ID: prj_demo_001
Project schema version: 1.0
Tempo: 96 BPM
Time signature: 4/4
Key: C major
Length: 10 seconds (441000 frames at 44100 Hz, 2 channels, 16-bit)
Loop: 0 - 10 seconds, samples 0 - 441000 (half-open)
Stems: 3

Files (same folder, no .fspro)
------------------------------
- prj_demo_001.adaptive.json | adaptive manifest | format_version 1.0
- prj_demo_001.stem.t_lead.wav | role melody | tracks t_lead | default_volume 0.7943282347242815
- prj_demo_001.stem.t_pad.wav | role pad | tracks t_pad | default_volume 0.3981071705534972
- prj_demo_001.stem.t_bass.wav | role bass | tracks t_bass | default_volume 0.6309573444801932
- prj_demo_001.mid | MIDI (SMF format 1)
- prj_demo_001.credits.json | credits manifest
- README.txt | this file

Stem mix
--------
- Every stem starts at 0 and has the same frames/format (441000 frames, 44100 Hz, 2 channels, 16-bit).
- Apply each stem's default_volume once. Grouped stems bake group track gains and use default_volume 1.0; do not add per-track gain again.
- Session volume, mute and solo are not applied to stems.
- Loop is half-open [start_sample, end_sample); the WAV smpl chunk is inclusive.

Layers
------
none

Segments
--------
none

Parameters
----------
none

Transitions
-----------
none

Credits
-------
See prj_demo_001.credits.json for source names, versions, licenses and commercial_use.

FMOD import notes
-----------------
1. Import the stem WAV files as audio assets and keep their file names; import prj_demo_001.mid as MIDI if you need the score.
2. Set the loop region from the loop line above (half-open samples/seconds); the WAV smpl chunk carries the same loop inclusive.
3. Start all stems together and mix them using each stem's default_volume; route tracks/layers to FMOD groups as needed.
4. Drive layers from game parameters using the metadata above; segments and transitions are metadata only (no transition audio).
5. No .fspro is included; build the FMOD event/instrument from these assets in FMOD Studio.
`;

function readmeFor(project: ProjectView): string {
  const manifest = buildAdaptiveManifest(project);
  return buildFmodReadme(
    manifest,
    `${manifest.project_id}.mid`,
    `${manifest.project_id}.credits.json`,
  );
}

describe("buildFmodReadme", () => {
  it("matches the demo sample byte for byte", () => {
    expect(readmeFor(demoProject)).toBe(DEMO_README);
  });

  it("writes none (linear) without a loop", () => {
    const readme = readmeFor(withoutLoop(demoProject));
    expect(readme).toContain("Loop: none (linear)\n");
  });

  it("falls back to project names for an empty project id", () => {
    const readme = readmeFor({ ...demoProject, id: "" });
    expect(readme).toContain("Project ID: project\n");
    expect(readme).toContain("- project.adaptive.json | adaptive manifest | format_version 1.0\n");
    expect(readme).toContain("- project.mid | MIDI (SMF format 1)\n");
    expect(readme).toContain("- project.credits.json | credits manifest\n");
    expect(readme).toContain("See project.credits.json for source names");
  });

  it("renders layers, segments, parameters and transitions blocks with optional section_id", () => {
    const project: ProjectView = {
      ...demoProject,
      adaptive: {
        layers: [
          { id: "layer_base", name: "base" },
          { id: "layer_sparse", name: "sparse" },
        ],
        segments: [
          { id: "seg_a", name: "Theme A", start_tick: 0, end_tick: 3840, section_id: "sec_a" },
          { id: "seg_b", name: "Theme A'", start_tick: 3840, end_tick: 7680 },
        ],
        parameters: [{ id: "param_intensity", name: "intensity", min: 0, max: 1, default: 0 }],
        transitions: [
          {
            id: "tr_a_b",
            from_segment_id: "seg_a",
            to_segment_id: "seg_b",
            kind: "crossfade",
            duration_ticks: 960,
          },
        ],
      },
      tracks: demoProject.tracks.map((track) =>
        track.id === "t_pad"
          ? { ...track, layer_id: "layer_base" }
          : track.id === "t_lead"
            ? { ...track, layer_id: "layer_sparse" }
            : track,
      ),
    };
    const readme = readmeFor(project);

    expect(readme).toContain(
      [
        "Layers",
        "------",
        "- layer_base | base | tracks t_pad",
        "- layer_sparse | sparse | tracks t_lead",
      ].join("\n"),
    );
    expect(readme).toContain(
      [
        "Segments",
        "--------",
        "- seg_a | Theme A | ticks 0-3840 | seconds 0-5 | section sec_a",
        "- seg_b | Theme A' | ticks 3840-7680 | seconds 5-10",
      ].join("\n"),
    );
    expect(readme).toContain(
      [
        "Parameters",
        "----------",
        "- param_intensity | intensity | min 0 | max 1 | default 0",
      ].join("\n"),
    );
    expect(readme).toContain(
      [
        "Transitions",
        "-----------",
        "- tr_a_b | seg_a -> seg_b | crossfade | 960 ticks (1.25 seconds)",
      ].join("\n"),
    );
    expect(readme).toContain("format_version 1.3");
  });

  it("folds CR/LF in text values into spaces without breaking lines", () => {
    const project: ProjectView = {
      ...demoProject,
      title: "Line1\r\nLine2",
      adaptive: {
        layers: [{ id: "layer_base", name: "base\nline" }],
      },
      tracks: demoProject.tracks.map((track) =>
        track.id === "t_pad"
          ? { ...track, layer_id: "layer_base" }
          : track.id === "t_lead"
            ? { ...track, role: "melody\r\nline" }
            : track,
      ),
    };
    const readme = readmeFor(project);
    expect(readme).toContain("Project: Line1 Line2\n");
    expect(readme).toContain("- layer_base | base line | tracks t_pad\n");
    expect(readme).toContain(
      "- prj_demo_001.stem.t_lead.wav | role melody line | tracks t_lead |",
    );
    expect(readme).not.toContain("\r");
  });

  it("is UTF-8, LF-only, single trailing newline, no placeholders and no timestamps", () => {
    const manifest = buildAdaptiveManifest(demoProject, {
      createdAt: "2026-12-22T12:00:00.000Z",
    });
    const readme = buildFmodReadme(
      manifest,
      "prj_demo_001.mid",
      "prj_demo_001.credits.json",
    );
    expect(readme.endsWith("\n")).toBe(true);
    expect(readme.endsWith("\n\n")).toBe(false);
    expect(readme).not.toContain("\r");
    expect(readme).not.toContain("{");
    expect(readme).not.toContain(manifest.created_at);
    expect(readme).not.toContain("/home");
    expect(TEXT_DECODER.decode(new TextEncoder().encode(readme))).toBe(readme);
  });

  it("is identical across two calls", () => {
    expect(readmeFor(demoProject)).toBe(readmeFor(demoProject));
  });
});

describe("exportFileMime", () => {
  it("maps pack extensions to their browser MIME types", () => {
    expect(exportFileMime("a.json")).toBe("application/json");
    expect(exportFileMime("a.wav")).toBe("audio/wav");
    expect(exportFileMime("a.mid")).toBe("audio/midi");
    expect(exportFileMime("README.txt")).toBe("text/plain;charset=utf-8");
    expect(exportFileMime("a.bin")).toBe("application/octet-stream");
  });
});

describe("exportFmodPack", () => {
  beforeEach(stubOfflineAudio);
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("returns the five file kinds in the fixed order", async () => {
    const result = await exportFmodPack(demoProject, {});
    expect(result.files.map((file) => file.name)).toEqual([
      "prj_demo_001.adaptive.json",
      "prj_demo_001.stem.t_lead.wav",
      "prj_demo_001.stem.t_pad.wav",
      "prj_demo_001.stem.t_bass.wav",
      "prj_demo_001.mid",
      "prj_demo_001.credits.json",
      "README.txt",
    ]);
    expect(new Set(result.files.map((file) => file.name)).size).toBe(7);
    for (const file of result.files) expect(file.data).toBeInstanceOf(Uint8Array);
    expect(result.warnings).toEqual([]);

    const manifest = JSON.parse(TEXT_DECODER.decode(result.files[0].data));
    const credits = JSON.parse(TEXT_DECODER.decode(result.files[5].data));
    expect(credits.format).toBe("bgm-tools-credits");
    expect(credits.created_at).toBe(manifest.created_at);
    expect(TEXT_DECODER.decode(result.files[6].data)).toBe(DEMO_README);
  });

  it("matches exportStems and exportMidi under the same timestamp", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-22T12:00:00.000Z"));
    const stems = await exportStems(demoProject, {});
    const midi = exportMidi(demoProject);
    const pack = await exportFmodPack(demoProject, {});

    const packManifest = JSON.parse(TEXT_DECODER.decode(pack.files[0].data));
    expect(packManifest).toEqual(stems.manifest);
    stems.stems.forEach((stem, index) => {
      expect(pack.files[1 + index].name).toBe(stem.file);
      expect(pack.files[1 + index].data).toEqual(stem.wav);
    });
    expect(pack.files[4].name).toBe(midi.file);
    expect(pack.files[4].data).toEqual(midi.midi);
    const packCredits = JSON.parse(TEXT_DECODER.decode(pack.files[5].data));
    expect(pack.files[5].name).toBe(stems.creditsFile);
    expect(packCredits).toEqual(stems.credits);
    expect(packCredits.created_at).toBe(packManifest.created_at);
    expect(TEXT_DECODER.decode(pack.files[6].data)).toBe(
      buildFmodReadme(packManifest, midi.file, stems.creditsFile),
    );
  });

  it("falls back to project names for an empty id and keeps README/determinism", async () => {
    const project: ProjectView = { ...demoProject, id: "" };
    const first = await exportFmodPack(project, {});
    const second = await exportFmodPack(project, {});
    expect(first.files.map((file) => file.name)).toEqual([
      "project.adaptive.json",
      "project.stem.t_lead.wav",
      "project.stem.t_pad.wav",
      "project.stem.t_bass.wav",
      "project.mid",
      "project.credits.json",
      "README.txt",
    ]);
    // README does not depend on timestamps, so both runs are byte-identical.
    expect(first.files[6].data).toEqual(second.files[6].data);
    const manifest = JSON.parse(TEXT_DECODER.decode(first.files[0].data));
    const credits = JSON.parse(TEXT_DECODER.decode(first.files[5].data));
    expect(manifest.project_id).toBe("project");
    expect(credits.project_id).toBe("project");
    expect(credits.created_at).toBe(manifest.created_at);
  });

  it("produces fallback credits in browser mode without calling listSoundSources", async () => {
    const result = await exportFmodPack(externalProject(), { desktop: false });
    const credits = JSON.parse(TEXT_DECODER.decode(result.files[5].data));
    expect(credits.sources).toEqual([
      {
        source_id: "sf2_pad",
        name: "sf2_pad",
        version: "",
        license_name: "",
        license_url: "",
        license_attribution: "",
        commercial_use: "unknown",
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

  it("uses injected source summaries for credits", async () => {
    const result = await exportFmodPack(externalProject(), {
      desktop: true,
      sources: [sourceSummary("sf2_pad", "allowed", { name: "Example Pad", version: "1.2.0" })],
      renderResult: renderResultWith([
        { track_id: "t_pad", ok: true, pcm: EXTERNAL_PCM, issues: [] },
      ]),
    });
    const credits = JSON.parse(TEXT_DECODER.decode(result.files[5].data));
    expect(credits.sources[0]).toMatchObject({
      source_id: "sf2_pad",
      name: "Example Pad",
      version: "1.2.0",
      commercial_use: "allowed",
    });
  });

  it("keeps warnings and fallback credits for an unresolved external source", async () => {
    const result = await exportFmodPack(externalProject(), {
      desktop: true,
      sources: [],
      renderResult: renderResultWith([
        {
          track_id: "t_pad",
          ok: false,
          pcm: null,
          issues: [{ code: "E_SOURCE_NOT_FOUND", path: "", message: "missing" }],
        },
      ]),
    });
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0].code).toBe("W_INSTRUMENT_UNRESOLVED");
    const credits = JSON.parse(TEXT_DECODER.decode(result.files[5].data));
    expect(credits.sources[0]).toMatchObject({
      source_id: "sf2_pad",
      name: "sf2_pad",
      commercial_use: "unknown",
    });
    expect(result.files).toHaveLength(7);
  });

  it("keeps resolved summary credits for a failed render", async () => {
    const result = await exportFmodPack(externalProject(), {
      desktop: true,
      sources: [sourceSummary("sf2_pad", "allowed", { name: "Example Pad" })],
      renderResult: renderResultWith([
        {
          track_id: "t_pad",
          ok: false,
          pcm: null,
          issues: [{ code: "E_LOAD_FAILED", path: "", message: "corrupt" }],
        },
      ]),
    });
    expect(result.warnings).toHaveLength(1);
    const credits = JSON.parse(TEXT_DECODER.decode(result.files[5].data));
    expect(credits.sources[0]).toMatchObject({
      source_id: "sf2_pad",
      name: "Example Pad",
      commercial_use: "allowed",
    });
  });

  it("rejects an invalid loop before any rendering", async () => {
    await expect(
      exportFmodPack({ ...demoProject, loop: { start_tick: 3840, end_tick: 1920 } }, {}),
    ).rejects.toThrow(/Invalid loop/);
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it("rejects an invalid adaptive block before any rendering", async () => {
    await expect(
      exportFmodPack(
        {
          ...demoProject,
          adaptive: {
            segments: [
              { id: "seg_a", name: "A", start_tick: 0, end_tick: 3840 },
              { id: "seg_a", name: "dup", start_tick: 0, end_tick: 1920 },
            ],
          },
        },
        {},
      ),
    ).rejects.toThrow(/Duplicate adaptive segment id/);
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it("rejects dangling stem_id and layer_id before rendering", async () => {
    await expect(
      exportFmodPack(
        {
          ...demoProject,
          adaptive: { stems: [{ id: "stem_low", name: "Low" }] },
          tracks: demoProject.tracks.map((track) =>
            track.id === "t_pad" ? { ...track, stem_id: "stem_missing" } : track,
          ),
        },
        {},
      ),
    ).rejects.toThrow(/Dangling stem_id "stem_missing"/);

    await expect(
      exportFmodPack(
        {
          ...demoProject,
          adaptive: { layers: [{ id: "layer_base", name: "base" }] },
          tracks: demoProject.tracks.map((track) =>
            track.id === "t_pad" ? { ...track, layer_id: "layer_missing" } : track,
          ),
        },
        {},
      ),
    ).rejects.toThrow(/Dangling layer_id "layer_missing"/);
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it("rejects an empty track list before rendering", async () => {
    await expect(exportFmodPack({ ...demoProject, tracks: [] }, {})).rejects.toThrow(
      /Project has no tracks/,
    );
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it("rejects more than 32 output stems before rendering", async () => {
    const [track] = demoProject.tracks;
    const project: ProjectView = {
      ...demoProject,
      tracks: Array.from({ length: 33 }, (_, index) => ({
        ...track,
        id: `t_${index}`,
        stem_id: undefined,
      })),
    };
    await expect(exportFmodPack(project, {})).rejects.toThrow(/Too many output stems \(33\)/);
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it("rejects projects longer than 10 minutes before rendering", async () => {
    const long: ProjectView = { ...demoProject, tempo: 20, length_ticks: 192000 };
    await expect(exportFmodPack(long, {})).rejects.toThrow(/capped/);
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it.each(["unknown", "not_allowed"])(
    "still builds the pack when commercial_use is %s, recording it in credits",
    async (commercialUse) => {
      const result = await exportFmodPack(externalProject(), {
        desktop: true,
        sources: [sourceSummary("sf2_pad", commercialUse)],
        renderResult: renderResultWith([
          { track_id: "t_pad", ok: true, pcm: EXTERNAL_PCM, issues: [] },
        ]),
      });
      expect(result.warnings).toEqual([]);
      expect(FakeOfflineAudioContext.instances.length).toBeGreaterThan(0);
      const credits = JSON.parse(TEXT_DECODER.decode(result.files[5].data));
      expect(credits.sources[0]).toMatchObject({
        source_id: "sf2_pad",
        commercial_use: commercialUse,
      });
    },
  );

  it("rejects a missing OfflineAudioContext", async () => {
    vi.stubGlobal("OfflineAudioContext", undefined);
    await expect(exportFmodPack(demoProject, {})).rejects.toThrow(
      /Offline audio rendering is not available/,
    );
  });

  it("rejects a project whose MIDI cannot be encoded", async () => {
    const badMeter: ProjectView = {
      ...demoProject,
      time_signature: { numerator: 4, denominator: 3 },
    };
    await expect(exportFmodPack(badMeter, {})).rejects.toThrow(
      /Invalid time signature denominator/,
    );
  });
});
