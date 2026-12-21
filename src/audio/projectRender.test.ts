import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseProject, type ProjectView, type Track } from "../project";
import type { ProjectRenderResult, SoundSourceSummary } from "../tauri";

const tauri = vi.hoisted(() => ({
  isTauri: vi.fn(),
  renderProjectTracks: vi.fn(),
}));

vi.mock("../tauri", () => tauri);

import {
  ExportBlockedError,
  cancelPendingProjectRender,
  exportTrackWarnings,
  externalPcmMap,
  getCachedProjectRender,
  hasExternalTracks,
  invalidateProjectRender,
  isDesktopRuntime,
  isExternalTrack,
  licenseGateIssues,
  loadProjectRender,
  pcmToAudioBuffer,
  pcmToFloat32,
  renderCacheKey,
} from "./projectRender";

function makeTrack(
  id: string,
  sourceId = "synth_8bit",
  preset = "square_lead",
): Track {
  return {
    id,
    name: id,
    role: "melody",
    instrument_ref: { source_id: sourceId, preset },
    notes: [],
  };
}

function makeProject(tracks: Track[]): ProjectView {
  return {
    schema_version: "1.0",
    id: `prj_${tracks.map((track) => track.id).join("_")}`,
    title: "Test",
    ppq: 480,
    tempo: 120,
    time_signature: { numerator: 4, denominator: 4 },
    key: { tonic: "C", mode: "major" },
    length_ticks: 480,
    metadata: { version: "1", source: { kind: "human" } },
    tracks,
  };
}

function okResult(overrides: Partial<ProjectRenderResult> = {}): ProjectRenderResult {
  return {
    ok: true,
    sample_rate: 44100,
    channels: 1,
    encoding: "i16le",
    frames: 4,
    tracks: [],
    issues: [],
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function source(
  id: string,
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
    commercial_use: "allowed",
    tags: [],
    default_preset: "",
    presets: [],
    ...overrides,
  };
}

describe("projectRender helpers", () => {
  beforeEach(() => {
    invalidateProjectRender();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("classifies external tracks and detects them", () => {
    const synth = makeTrack("t_synth", "synth_8bit");
    const external = makeTrack("t_sf2", "sf2_gm_basic", "flute");
    expect(isExternalTrack(synth)).toBe(false);
    expect(isExternalTrack(external)).toBe(true);
    expect(hasExternalTracks(makeProject([synth]))).toBe(false);
    expect(hasExternalTracks(makeProject([synth, external]))).toBe(true);
  });

  it("isDesktopRuntime is false without a window and checks Tauri when present", () => {
    tauri.isTauri.mockReturnValue(true);
    expect(isDesktopRuntime()).toBe(false);
    vi.stubGlobal("window", {});
    expect(isDesktopRuntime()).toBe(true);
    tauri.isTauri.mockReturnValue(false);
    expect(isDesktopRuntime()).toBe(false);
  });

  it("uses the full project JSON as the render cache key", () => {
    const first = makeProject([makeTrack("t", "sf2_x", "p")]);
    const second = makeProject([makeTrack("t", "sf2_x", "p")]);
    expect(renderCacheKey(first)).toBe(renderCacheKey(second));
    expect(renderCacheKey(first)).not.toBe(
      renderCacheKey({ ...first, tempo: 121 }),
    );
  });

  it("ignores updated_at when building the render cache key", () => {
    const raw = {
      schema_version: "1.0",
      id: "prj_save",
      title: "Test",
      ppq: 480,
      tempo: 120,
      time_signature: { numerator: 4, denominator: 4 },
      key: { tonic: "C", mode: "major" },
      length_ticks: 480,
      metadata: { version: "1", source: { kind: "human" } },
      tracks: [],
    };
    const first = parseProject(JSON.stringify({ ...raw, updated_at: "2026-01-01T00:00:00.000Z" })).project;
    const second = parseProject(JSON.stringify({ ...raw, updated_at: "2026-01-02T00:00:00.000Z" })).project;
    if (!first || !second) throw new Error("test project must parse");
    expect(renderCacheKey(first)).toBe(renderCacheKey(second));
  });

  it("converts i16 PCM to float32 on the contract scale", () => {
    expect(Array.from(pcmToFloat32(new Int16Array([-32768, -1, 0, 32767])))).toEqual([
      -1,
      -1 / 32768,
      0,
      1,
    ]);
  });

  it("builds a mono 44100 Hz AudioBuffer from PCM", () => {
    const created: Array<{ channels: number; length: number; sampleRate: number }> = [];
    const data = new Float32Array(3);
    const context = {
      createBuffer(channels: number, length: number, sampleRate: number) {
        created.push({ channels, length, sampleRate });
        return { getChannelData: () => data };
      },
    } as unknown as BaseAudioContext;
    const buffer = pcmToAudioBuffer(context, new Int16Array([-32768, 0, 32767]));
    expect(created).toEqual([{ channels: 1, length: 3, sampleRate: 44100 }]);
    expect(buffer.getChannelData(0)).toBe(data);
    expect(Array.from(data)).toEqual([-1, 0, 1]);
  });

  it("maps only external tracks to PCM or null", () => {
    const project = makeProject([
      makeTrack("t_synth", "synth_8bit", "square_lead"),
      makeTrack("t_ok", "sf2_a", "p"),
      makeTrack("t_fail", "sf2_b", "p"),
      makeTrack("t_missing", "sf2_c", "p"),
    ]);
    const pcm = new Int16Array([1, 2, 3]);
    const result = okResult({
      tracks: [
        { track_id: "t_ok", ok: true, pcm, issues: [] },
        {
          track_id: "t_fail",
          ok: false,
          pcm: null,
          issues: [{ code: "E_LOAD_FAILED", path: "a.wav", message: "bad" }],
        },
      ],
    });
    const map = externalPcmMap(project, result);
    expect([...map.keys()]).toEqual(["t_ok", "t_fail", "t_missing"]);
    expect(map.get("t_ok")).toBe(pcm);
    expect(map.get("t_fail")).toBeNull();
    expect(map.get("t_missing")).toBeNull();
  });

  it("reports W_INSTRUMENT_UNRESOLVED for failed or missing external tracks", () => {
    const project = makeProject([
      makeTrack("t_synth", "synth_8bit", "square_lead"),
      makeTrack("t_ok", "sf2_ok", "piano"),
      makeTrack("t_fail", "sf2_bad", "flute"),
      makeTrack("t_missing", "sf2_ghost", "strings"),
    ]);
    const result = okResult({
      tracks: [
        { track_id: "t_ok", ok: true, pcm: new Int16Array(4), issues: [] },
        {
          track_id: "t_fail",
          ok: false,
          pcm: null,
          issues: [{ code: "E_PRESET_NOT_FOUND", path: "", message: "preset 'flute' not found" }],
        },
      ],
    });
    const warnings = exportTrackWarnings(project, result);
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toMatchObject({
      code: "W_INSTRUMENT_UNRESOLVED",
      path: "/tracks/2/instrument_ref",
    });
    expect(warnings[0].message).toContain("t_fail");
    expect(warnings[0].message).toContain("sf2_bad");
    expect(warnings[0].message).toContain("flute");
    expect(warnings[0].message).toContain("E_PRESET_NOT_FOUND");
    expect(warnings[0].message).toContain("preset 'flute' not found");
    expect(warnings[0].hint).toBeTruthy();
    expect(warnings[1]).toMatchObject({
      code: "W_INSTRUMENT_UNRESOLVED",
      path: "/tracks/3/instrument_ref",
    });
    expect(warnings[1].message).toContain("t_missing");
    expect(warnings[1].message).toContain("sf2_ghost");
    expect(exportTrackWarnings(makeProject([makeTrack("t_synth")]), okResult())).toEqual([]);
    expect(exportTrackWarnings(makeProject([]), okResult())).toEqual([]);
  });

  it("blocks installed referenced sources with commercial_use != allowed, sorted and deduped", () => {
    const project = makeProject([
      makeTrack("t1", "b_src", "p"),
      makeTrack("t2", "a_src", "p"),
      makeTrack("t3", "a_src", "p"),
      makeTrack("t4", "allowed_src", "p"),
      makeTrack("t5", "ghost_src", "p"),
      makeTrack("t6", "synth_8bit", "square_lead"),
      makeTrack("t7", "builtin_extra", "p"),
      makeTrack("t8", "weird_src", "p"),
      makeTrack("t9", "unused_src", "p"),
    ]);
    const sources = [
      source("a_src", { commercial_use: "unknown" }),
      source("b_src", { commercial_use: "not_allowed" }),
      source("allowed_src", { commercial_use: "allowed" }),
      source("builtin_extra", { builtin: true, commercial_use: "not_allowed" }),
      source("weird_src", { commercial_use: "maybe" }),
      source("unused_src", { commercial_use: "unknown" }),
    ];
    const issues = licenseGateIssues(project, sources);
    expect(issues.map((issue) => [issue.code, issue.path])).toEqual([
      ["W_LICENSE_UNKNOWN", ""],
      ["W_EXPORT_BLOCKED", ""],
      ["W_EXPORT_BLOCKED", ""],
      ["W_LICENSE_UNKNOWN", ""],
      ["W_EXPORT_BLOCKED", ""],
      ["W_EXPORT_BLOCKED", ""],
    ]);
    expect(issues[0].message).toContain("a_src");
    expect(issues[0].hint).toContain("Sounds");
    expect(issues[0].hint).toContain("allowed");
    expect(issues[2].message).toContain("b_src");
    expect(issues[2].message).toContain("not_allowed");
    expect(issues[3].message).toContain("unused_src");
    expect(issues[4].message).toContain("unused_src");
    expect(issues[5].message).toContain("weird_src");
    expect(issues.some((issue) => issue.message.includes("allowed_src"))).toBe(false);
    expect(issues.some((issue) => issue.message.includes("ghost_src"))).toBe(false);
    expect(issues.some((issue) => issue.message.includes("builtin_extra"))).toBe(false);
  });

  it("builds ExportBlockedError message sorted by source id", () => {
    const project = makeProject([
      makeTrack("t1", "z_src", "p"),
      makeTrack("t2", "a_src", "p"),
    ]);
    const issues = licenseGateIssues(project, [
      source("z_src", { commercial_use: "not_allowed" }),
      source("a_src", { commercial_use: "unknown" }),
    ]);
    const error = new ExportBlockedError(issues);
    expect(error).toBeInstanceOf(Error);
    expect(error.issues).toBe(issues);
    expect(error.message).toBe(
      "Export blocked: sound source 'a_src' (commercial_use=unknown); sound source 'z_src' (commercial_use=not_allowed)",
    );
  });
});

describe("loadProjectRender cache", () => {
  beforeEach(() => {
    invalidateProjectRender();
    vi.clearAllMocks();
  });

  it("caches a successful render until invalidated", async () => {
    const project = makeProject([makeTrack("t", "sf2_x", "p")]);
    const result = okResult({ frames: 4 });
    tauri.renderProjectTracks.mockResolvedValue(result);

    expect(getCachedProjectRender(project)).toBeNull();
    await expect(loadProjectRender(project)).resolves.toBe(result);
    expect(getCachedProjectRender(project)).toBe(result);
    await expect(loadProjectRender(project)).resolves.toBe(result);
    expect(tauri.renderProjectTracks).toHaveBeenCalledTimes(1);
    expect(tauri.renderProjectTracks).toHaveBeenCalledWith(renderCacheKey(project));

    invalidateProjectRender();
    expect(getCachedProjectRender(project)).toBeNull();
    await loadProjectRender(project);
    expect(tauri.renderProjectTracks).toHaveBeenCalledTimes(2);
  });

  it("does not cache a failed render result", async () => {
    const project = makeProject([makeTrack("t", "sf2_x", "p")]);
    const failed = okResult({
      ok: false,
      frames: 0,
      tracks: [],
      issues: [{ code: "E_RENDER_FAILED", path: "", message: "bad" }],
    });
    tauri.renderProjectTracks.mockResolvedValue(failed);

    await expect(loadProjectRender(project)).resolves.toBe(failed);
    expect(getCachedProjectRender(project)).toBeNull();
    await loadProjectRender(project);
    expect(tauri.renderProjectTracks).toHaveBeenCalledTimes(2);
  });

  it("dedupes concurrent requests for the same snapshot", async () => {
    const project = makeProject([makeTrack("t", "sf2_x", "p")]);
    const pending = deferred<ProjectRenderResult>();
    tauri.renderProjectTracks.mockReturnValue(pending.promise);

    const first = loadProjectRender(project);
    const second = loadProjectRender(project);
    expect(tauri.renderProjectTracks).toHaveBeenCalledTimes(1);
    const result = okResult();
    pending.resolve(result);
    await expect(first).resolves.toBe(result);
    await expect(second).resolves.toBe(result);
    expect(getCachedProjectRender(project)).toBe(result);
  });

  it("returns null and skips cache when invalidated mid-flight", async () => {
    const project = makeProject([makeTrack("t", "sf2_x", "p")]);
    const pending = deferred<ProjectRenderResult>();
    tauri.renderProjectTracks.mockReturnValue(pending.promise);

    const loading = loadProjectRender(project);
    invalidateProjectRender();
    const result = okResult();
    pending.resolve(result);
    await expect(loading).resolves.toBeNull();
    expect(getCachedProjectRender(project)).toBeNull();
  });

  it("does not let an old in-flight result overwrite a newer snapshot", async () => {
    const project = makeProject([makeTrack("t", "sf2_x", "p")]);
    const first = deferred<ProjectRenderResult>();
    const second = deferred<ProjectRenderResult>();
    tauri.renderProjectTracks
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const oldLoad = loadProjectRender(project);
    invalidateProjectRender();
    const newLoad = loadProjectRender(project);
    first.resolve(okResult({ frames: 1 }));
    await expect(oldLoad).resolves.toBeNull();
    expect(getCachedProjectRender(project)).toBeNull();
    const fresh = okResult({ frames: 2 });
    second.resolve(fresh);
    await expect(newLoad).resolves.toBe(fresh);
    expect(getCachedProjectRender(project)).toBe(fresh);
  });

  it("gives each new load its own token so an older snapshot cannot overwrite a newer one", async () => {
    const projectA = makeProject([makeTrack("t_a", "sf2_a", "p")]);
    const projectB = makeProject([makeTrack("t_b", "sf2_b", "p")]);
    const pendingA = deferred<ProjectRenderResult>();
    const pendingB = deferred<ProjectRenderResult>();
    tauri.renderProjectTracks
      .mockReturnValueOnce(pendingA.promise)
      .mockReturnValueOnce(pendingB.promise);

    const loadA = loadProjectRender(projectA);
    const loadB = loadProjectRender(projectB);
    expect(tauri.renderProjectTracks).toHaveBeenCalledTimes(2);
    const freshB = okResult({ frames: 2 });
    pendingB.resolve(freshB);
    await expect(loadB).resolves.toBe(freshB);
    expect(getCachedProjectRender(projectB)).toBe(freshB);

    const staleA = okResult({ frames: 1 });
    pendingA.resolve(staleA);
    await expect(loadA).resolves.toBeNull();
    expect(getCachedProjectRender(projectB)).toBe(freshB);
    expect(getCachedProjectRender(projectA)).toBeNull();
  });

  it("drops an earlier in-flight result once a later snapshot starts loading", async () => {
    const projectA = makeProject([makeTrack("t_a", "sf2_a", "p")]);
    const projectB = makeProject([makeTrack("t_b", "sf2_b", "p")]);
    const pendingA = deferred<ProjectRenderResult>();
    const pendingB = deferred<ProjectRenderResult>();
    tauri.renderProjectTracks
      .mockReturnValueOnce(pendingA.promise)
      .mockReturnValueOnce(pendingB.promise);

    const loadA = loadProjectRender(projectA);
    const loadB = loadProjectRender(projectB);
    pendingA.resolve(okResult({ frames: 1 }));
    await expect(loadA).resolves.toBeNull();
    expect(getCachedProjectRender(projectA)).toBeNull();
    expect(getCachedProjectRender(projectB)).toBeNull();

    const freshB = okResult({ frames: 2 });
    pendingB.resolve(freshB);
    await expect(loadB).resolves.toBe(freshB);
    expect(getCachedProjectRender(projectB)).toBe(freshB);
  });

  it("cancels in-flight work while keeping a finished cache entry", async () => {
    const finished = makeProject([makeTrack("t_done", "sf2_a", "p")]);
    const result = okResult();
    tauri.renderProjectTracks.mockResolvedValueOnce(result);
    await loadProjectRender(finished);

    const pendingProject = makeProject([makeTrack("t_new", "sf2_b", "p")]);
    const pending = deferred<ProjectRenderResult>();
    tauri.renderProjectTracks.mockReturnValueOnce(pending.promise);
    const loading = loadProjectRender(pendingProject);

    cancelPendingProjectRender();
    pending.resolve(okResult());
    await expect(loading).resolves.toBeNull();
    expect(getCachedProjectRender(finished)).toBe(result);
    await expect(loadProjectRender(finished)).resolves.toBe(result);
    expect(tauri.renderProjectTracks).toHaveBeenCalledTimes(2);
  });
});
