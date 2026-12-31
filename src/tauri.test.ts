import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const dialog = vi.hoisted(() => ({ open: vi.fn(), save: vi.fn() }));
const fs = vi.hoisted(() => ({
  writeFile: vi.fn(),
  open: vi.fn(),
  lstat: vi.fn(),
  exists: vi.fn(),
  remove: vi.fn(),
}));
const pathApi = vi.hoisted(() => ({
  join: vi.fn(async (...parts: string[]) => parts.join("/")),
}));
const core = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/plugin-dialog", () => dialog);
vi.mock("@tauri-apps/plugin-fs", () => fs);
vi.mock("@tauri-apps/api/path", () => pathApi);
vi.mock("@tauri-apps/api/core", () => core);

import {
  applyProjectPatch,
  deleteProviderApiKey,
  deleteSoundSource,
  fileName,
  loadProviderApiKey,
  importSoundSource,
  isSafeExportName,
  listSoundSources,
  openProjectFile,
  parseRenderContainer,
  pickExportDirectory,
  previewSoundSource,
  renderProjectTracks,
  saveProviderApiKey,
  saveProjectFile,
  saveSfxWav,
  updateSoundSourceLicense,
  updateSoundSourcePresetTags,
  updateSoundSourceTags,
  validateJson,
  withJsonExtension,
  writeExportFiles,
} from "./tauri";

const PROJECT_FILTER = { name: "Project", extensions: ["json"] };

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => vi.unstubAllGlobals());

describe("loadProviderApiKey", () => {
  it("invokes the load command without parameters and returns the payload", async () => {
    core.invoke.mockResolvedValue({ ok: true, api_key: "stored-key", error: "" });
    await expect(loadProviderApiKey()).resolves.toEqual({
      ok: true,
      api_key: "stored-key",
      error: "",
    });
    expect(core.invoke).toHaveBeenCalledWith("load_provider_api_key");
  });

  it("degrades missing fields, malformed responses and rejections to E_CREDENTIAL_FAILED", async () => {
    const cases: Array<[unknown, object]> = [
      [null, { ok: false, api_key: "", error: "E_CREDENTIAL_FAILED" }],
      [{}, { ok: false, api_key: "", error: "E_CREDENTIAL_FAILED" }],
      [
        { ok: true, api_key: 123, error: "" },
        { ok: false, api_key: "", error: "E_CREDENTIAL_FAILED" },
      ],
      [
        { ok: "yes", api_key: "", error: "" },
        { ok: false, api_key: "", error: "E_CREDENTIAL_FAILED" },
      ],
      [
        { ok: false, api_key: "leaked", error: "E_CREDENTIAL_UNAVAILABLE" },
        { ok: false, api_key: "", error: "E_CREDENTIAL_UNAVAILABLE" },
      ],
    ];
    for (const [response, expected] of cases) {
      core.invoke.mockResolvedValue(response);
      await expect(loadProviderApiKey()).resolves.toEqual(expected);
    }
    core.invoke.mockRejectedValue(new Error("denied"));
    await expect(loadProviderApiKey()).resolves.toEqual({
      ok: false,
      api_key: "",
      error: "E_CREDENTIAL_FAILED",
    });
  });

  it("normalizes unknown error codes and clears api_key on failures", async () => {
    core.invoke.mockResolvedValue({ ok: false, api_key: "leaked", error: "platform error" });
    await expect(loadProviderApiKey()).resolves.toEqual({
      ok: false,
      api_key: "",
      error: "E_CREDENTIAL_FAILED",
    });
    core.invoke.mockResolvedValue({ ok: false, api_key: "", error: "E_CREDENTIAL_INVALID" });
    await expect(loadProviderApiKey()).resolves.toEqual({
      ok: false,
      api_key: "",
      error: "E_CREDENTIAL_INVALID",
    });
  });
});

describe("saveProviderApiKey", () => {
  it("invokes the save command with the apiKey parameter", async () => {
    core.invoke.mockResolvedValue({ ok: true, error: "" });
    await expect(saveProviderApiKey("  key  ")).resolves.toEqual({ ok: true, error: "" });
    expect(core.invoke).toHaveBeenCalledWith("save_provider_api_key", { apiKey: "  key  " });
  });

  it("normalizes failures and rejections without echoing the key", async () => {
    core.invoke.mockResolvedValue({ ok: false, error: "E_CREDENTIAL_UNAVAILABLE" });
    await expect(saveProviderApiKey("secret-key")).resolves.toEqual({
      ok: false,
      error: "E_CREDENTIAL_UNAVAILABLE",
    });
    core.invoke.mockResolvedValue({ ok: false, error: "raw platform secret-key error" });
    await expect(saveProviderApiKey("secret-key")).resolves.toEqual({
      ok: false,
      error: "E_CREDENTIAL_FAILED",
    });
    core.invoke.mockResolvedValue({ nope: true });
    await expect(saveProviderApiKey("secret-key")).resolves.toEqual({
      ok: false,
      error: "E_CREDENTIAL_FAILED",
    });
    core.invoke.mockRejectedValue(new Error("secret-key rejected"));
    await expect(saveProviderApiKey("secret-key")).resolves.toEqual({
      ok: false,
      error: "E_CREDENTIAL_FAILED",
    });
  });
});

describe("deleteProviderApiKey", () => {
  it("invokes the delete command without parameters", async () => {
    core.invoke.mockResolvedValue({ ok: true, error: "" });
    await expect(deleteProviderApiKey()).resolves.toEqual({ ok: true, error: "" });
    expect(core.invoke).toHaveBeenCalledWith("delete_provider_api_key");
  });

  it("normalizes malformed responses and rejections", async () => {
    for (const response of [null, { ok: 1, error: "" }, { ok: false, error: "bad" }]) {
      core.invoke.mockResolvedValue(response);
      await expect(deleteProviderApiKey()).resolves.toEqual({
        ok: false,
        error: "E_CREDENTIAL_FAILED",
      });
    }
    core.invoke.mockRejectedValue(new Error("denied"));
    await expect(deleteProviderApiKey()).resolves.toEqual({
      ok: false,
      error: "E_CREDENTIAL_FAILED",
    });
  });
});

describe("fileName", () => {
  it("takes the last segment for both separators", () => {
    expect(fileName("/tmp/projects/prj.json")).toBe("prj.json");
    expect(fileName("C:\\projects\\prj.json")).toBe("prj.json");
    expect(fileName("prj.json")).toBe("prj.json");
  });

  it("ignores trailing separators", () => {
    expect(fileName("/tmp/projects/")).toBe("projects");
    expect(fileName("C:\\projects\\")).toBe("projects");
    expect(fileName("/")).toBe("");
  });
});

describe("isSafeExportName", () => {
  it("accepts contract-generated export names", () => {
    expect(isSafeExportName("prj_demo_001.wav")).toBe(true);
    expect(isSafeExportName("prj_demo_001.manifest.json")).toBe(true);
    expect(isSafeExportName("prj_demo_001.stem.t_lead.wav")).toBe(true);
  });

  it("rejects path traversal and empty names", () => {
    expect(isSafeExportName("../evil.wav")).toBe(false);
    expect(isSafeExportName("dir/evil.wav")).toBe(false);
    expect(isSafeExportName("dir\\evil.wav")).toBe(false);
    expect(isSafeExportName("")).toBe(false);
    expect(isSafeExportName(".")).toBe(false);
    expect(isSafeExportName("..")).toBe(false);
  });
});

describe("validateJson", () => {
  it("invokes validation with only the JSON text", async () => {
    const report = { valid: true, errors: [], warnings: [] };
    core.invoke.mockResolvedValue(report);

    await expect(validateJson("{}")).resolves.toEqual(report);
    expect(core.invoke).toHaveBeenCalledWith("validate_project_json", { json: "{}" });
  });
});

describe("applyProjectPatch", () => {
  it("invokes the patch command with the project and patch text", async () => {
    const outcome = {
      ok: true,
      json: '{"id":"prj"}',
      report: { valid: true, errors: [], warnings: [] },
    };
    core.invoke.mockResolvedValue(outcome);

    await expect(applyProjectPatch('{"id":"prj"}', '{"op":"replace_range"}')).resolves.toEqual(
      outcome,
    );
    expect(core.invoke).toHaveBeenCalledWith("apply_project_patch", {
      json: '{"id":"prj"}',
      patch: '{"op":"replace_range"}',
    });
  });

  it("passes a rejected outcome straight through", async () => {
    const outcome = {
      ok: false,
      json: null,
      report: {
        valid: false,
        errors: [{ code: "E_RANGE", path: "/payload/notes/0", message: "pitch 200" }],
        warnings: [],
      },
    };
    core.invoke.mockResolvedValue(outcome);

    await expect(applyProjectPatch("{}", "{}")).resolves.toEqual(outcome);
  });
});

describe("listSoundSources", () => {
  it("invokes the list command without parameters and returns the payload", async () => {
    const payload = {
      directory: "/data/sound-sources",
      sources: [
        {
          id: "synth_8bit",
          name: "Built-in 8-bit Synth",
          version: "0.1.0",
          builtin: true,
          type: "synth",
          license_name: "Project license (TBD)",
          license_url: "",
          license_attribution: "",
          commercial_use: "allowed",
          tags: ["8-bit", "chiptune", "synth", "retro", "electronic"],
          default_preset: "square_lead",
          import_group: "",
          presets: [{ id: "square_lead", name: "Square Lead", tags: ["lead"] }],
        },
      ],
      issues: [],
    };
    core.invoke.mockResolvedValue(payload);

    await expect(listSoundSources()).resolves.toEqual(payload);
    expect(core.invoke).toHaveBeenCalledWith("list_sound_sources");
  });

  it("degrades missing fields to empty values", async () => {
    core.invoke.mockResolvedValue(null);
    await expect(listSoundSources()).resolves.toEqual({
      directory: "",
      sources: [],
      issues: [],
    });

    core.invoke.mockResolvedValue({ directory: 3, sources: "nope", issues: null });
    await expect(listSoundSources()).resolves.toEqual({
      directory: "",
      sources: [],
      issues: [],
    });
  });

  it("degrades missing or malformed version/builtin/tags/default_preset/import_group fields on each source", async () => {
    core.invoke.mockResolvedValue({
      directory: "/data/sound-sources",
      sources: [
        {
          id: "piano",
          name: "Piano",
          type: "sfz",
          commercial_use: "unknown",
          presets: [{ id: "a", name: "A" }, null, { id: 3 }],
        },
        {
          id: "bad",
          name: "Bad",
          version: 3,
          builtin: "yes",
          tags: "warm",
          default_preset: 7,
          import_group: 9,
          type: "sf2",
          commercial_use: "unknown",
          presets: null,
        },
        null,
      ],
      issues: [],
    });
    await expect(listSoundSources()).resolves.toEqual({
      directory: "/data/sound-sources",
      sources: [
        {
          id: "piano",
          name: "Piano",
          version: "",
          builtin: false,
          type: "sfz",
          license_name: "",
          license_url: "",
          license_attribution: "",
          commercial_use: "unknown",
          tags: [],
          default_preset: "",
          import_group: "",
          presets: [
            { id: "a", name: "A", tags: [] },
            { id: "", name: "", tags: [] },
          ],
        },
        {
          id: "bad",
          name: "Bad",
          version: "",
          builtin: false,
          type: "sf2",
          license_name: "",
          license_url: "",
          license_attribution: "",
          commercial_use: "unknown",
          tags: [],
          default_preset: "",
          import_group: "",
          presets: [],
        },
      ],
      issues: [],
    });
  });

  it("keeps tags/default_preset/import_group and preset tags from the summary", async () => {
    core.invoke.mockResolvedValue({
      directory: "/data/sound-sources",
      sources: [
        {
          id: "sf2_gm_basic",
          name: "Example GM SoundFont",
          version: "1.0.0",
          builtin: false,
          type: "sf2",
          license_name: "CC0 1.0",
          license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
          license_attribution: "Example author",
          commercial_use: "unknown",
          tags: ["orchestral", "warm"],
          default_preset: "flute",
          import_group: "GeneralUser GS",
          presets: [
            { id: "flute", name: "Flute", tags: ["melody", 3] },
            { id: "piano", name: "Piano", tags: "warm" },
          ],
        },
      ],
      issues: [],
    });
    await expect(listSoundSources()).resolves.toEqual({
      directory: "/data/sound-sources",
      sources: [
        {
          id: "sf2_gm_basic",
          name: "Example GM SoundFont",
          version: "1.0.0",
          builtin: false,
          type: "sf2",
          license_name: "CC0 1.0",
          license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
          license_attribution: "Example author",
          commercial_use: "unknown",
          tags: ["orchestral", "warm"],
          default_preset: "flute",
          import_group: "GeneralUser GS",
          presets: [
            { id: "flute", name: "Flute", tags: ["melody"] },
            { id: "piano", name: "Piano", tags: [] },
          ],
        },
      ],
      issues: [],
    });
  });
});

describe("importSoundSource", () => {
  it("invokes the import command with sourcePath/overwrite and returns the payload", async () => {
    const payload = {
      ok: true,
      directory: "/data/sound-sources",
      imported: ["Piano"],
      conflicts: [],
      issues: [],
    };
    core.invoke.mockResolvedValue(payload);

    await expect(importSoundSource("/tmp/Piano.zip")).resolves.toEqual(payload);
    expect(core.invoke).toHaveBeenCalledWith("import_sound_source", {
      sourcePath: "/tmp/Piano.zip",
      overwrite: false,
    });

    await importSoundSource("/tmp/Piano.zip", true);
    expect(core.invoke).toHaveBeenLastCalledWith("import_sound_source", {
      sourcePath: "/tmp/Piano.zip",
      overwrite: true,
    });
  });

  it("passes conflicts and issues through with normalized conflict structure", async () => {
    const conflict = {
      name: "Piano",
      folder: "Piano",
      existing: { version: "1.9", file_count: 2, total_bytes: 100 },
      incoming: { version: "1.10", file_count: 1, total_bytes: 50 },
      comparison: "newer",
    };
    core.invoke.mockResolvedValue({
      ok: false,
      directory: "/data/sound-sources",
      imported: [],
      conflicts: [
        conflict,
        {
          name: 1,
          existing: { version: 2, file_count: -1, total_bytes: Number.NaN },
          incoming: null,
          comparison: "sideways",
        },
        {
          name: "Fractional",
          folder: "Fractional",
          existing: { version: "1.0", file_count: 1.5, total_bytes: 2.0 },
          incoming: { version: "1.0", file_count: Infinity, total_bytes: -0.5 },
          comparison: "same",
        },
        null,
      ],
      issues: [],
    });

    await expect(importSoundSource("/tmp/Piano")).resolves.toEqual({
      ok: false,
      directory: "/data/sound-sources",
      imported: [],
      conflicts: [
        conflict,
        {
          name: "",
          folder: "",
          existing: { version: "", file_count: 0, total_bytes: 0 },
          incoming: { version: "", file_count: 0, total_bytes: 0 },
          comparison: "unknown",
        },
        {
          name: "Fractional",
          folder: "Fractional",
          existing: { version: "1.0", file_count: 0, total_bytes: 2 },
          incoming: { version: "1.0", file_count: 0, total_bytes: 0 },
          comparison: "same",
        },
      ],
      issues: [],
    });
  });

  it("keeps failure issues and filters malformed imported ids", async () => {
    const issues = [
      {
        code: "E_FORMAT_UNSUPPORTED",
        path: "Piano.sf2",
        message: "failed to parse SoundFont 'Piano.sf2': missing phdr chunk",
        hint: "确认是标准 SF2。",
      },
    ];
    core.invoke.mockResolvedValue({
      ok: false,
      directory: "/data/sound-sources",
      imported: ["Good", 3, null],
      conflicts: [],
      issues,
    });

    await expect(importSoundSource("/tmp/Broken")).resolves.toEqual({
      ok: false,
      directory: "/data/sound-sources",
      imported: ["Good"],
      conflicts: [],
      issues,
    });
  });

  it("degrades missing or malformed fields to a failed empty result", async () => {
    core.invoke.mockResolvedValue(null);
    await expect(importSoundSource("/tmp/MyPack")).resolves.toEqual({
      ok: false,
      directory: "",
      imported: [],
      conflicts: [],
      issues: [],
    });

    core.invoke.mockResolvedValue({
      ok: "yes",
      directory: 3,
      imported: "nope",
      conflicts: "nope",
      issues: "nope",
    });
    await expect(importSoundSource("/tmp/MyPack")).resolves.toEqual({
      ok: false,
      directory: "",
      imported: [],
      conflicts: [],
      issues: [],
    });
  });
});

describe("deleteSoundSource", () => {
  it("invokes the delete command with sourceId and returns the payload", async () => {
    const payload = { ok: true, directory: "/data/sound-sources", issues: [] };
    core.invoke.mockResolvedValue(payload);

    await expect(deleteSoundSource("Piano")).resolves.toEqual(payload);
    expect(core.invoke).toHaveBeenCalledWith("delete_sound_source", { sourceId: "Piano" });
  });

  it("passes failure issues through", async () => {
    const issues = [
      {
        code: "E_SOURCE_NOT_FOUND",
        path: "",
        message: "sound source 'Ghost' is not installed in the sound source library",
        hint: "确认 source_id 后重试。",
      },
    ];
    core.invoke.mockResolvedValue({ ok: false, directory: "/data/sound-sources", issues });

    await expect(deleteSoundSource("Ghost")).resolves.toEqual({
      ok: false,
      directory: "/data/sound-sources",
      issues,
    });
  });

  it("degrades missing or malformed fields to a failed empty result", async () => {
    core.invoke.mockResolvedValue(null);
    await expect(deleteSoundSource("Piano")).resolves.toEqual({
      ok: false,
      directory: "",
      issues: [],
    });

    core.invoke.mockResolvedValue({ ok: "yes", directory: 3, issues: "nope" });
    await expect(deleteSoundSource("Piano")).resolves.toEqual({
      ok: false,
      directory: "",
      issues: [],
    });
  });
});

describe("updateSoundSourceTags", () => {
  it("invokes the update command with sourceId/tags and returns the payload", async () => {
    const payload = { ok: true, tags: ["warm", "piano"], issues: [] };
    core.invoke.mockResolvedValue(payload);

    await expect(
      updateSoundSourceTags("piano", [" Warm ", "piano", "warm"]),
    ).resolves.toEqual(payload);
    expect(core.invoke).toHaveBeenCalledWith("update_sound_source_tags", {
      sourceId: "piano",
      tags: [" Warm ", "piano", "warm"],
    });
  });

  it("passes failure issues through", async () => {
    const issues = [
      {
        code: "E_SOURCE_NOT_FOUND",
        path: "",
        message: "sound source 'Ghost' is not installed",
        hint: "Check the source id.",
      },
    ];
    core.invoke.mockResolvedValue({ ok: false, tags: [], issues });

    await expect(updateSoundSourceTags("Ghost", [])).resolves.toEqual({
      ok: false,
      tags: [],
      issues,
    });
  });

  it("degrades missing or malformed fields to a failed empty result", async () => {
    core.invoke.mockResolvedValue(null);
    await expect(updateSoundSourceTags("piano", [])).resolves.toEqual({
      ok: false,
      tags: [],
      issues: [],
    });

    core.invoke.mockResolvedValue({ ok: "yes", tags: "warm", issues: "nope" });
    await expect(updateSoundSourceTags("piano", [])).resolves.toEqual({
      ok: false,
      tags: [],
      issues: [],
    });
  });

  it("filters malformed tag entries", async () => {
    core.invoke.mockResolvedValue({ ok: true, tags: ["warm", 3, null], issues: [] });
    await expect(updateSoundSourceTags("piano", [])).resolves.toEqual({
      ok: true,
      tags: ["warm"],
      issues: [],
    });
  });
});

describe("updateSoundSourcePresetTags", () => {
  it("invokes the preset update command and returns the payload", async () => {
    const payload = {
      ok: true,
      preset_id: "flute",
      tags: ["lead", "warm"],
      issues: [],
    };
    core.invoke.mockResolvedValue(payload);

    await expect(
      updateSoundSourcePresetTags("gm_basic", "flute", [" Lead ", "lead", "warm"]),
    ).resolves.toEqual(payload);
    expect(core.invoke).toHaveBeenCalledWith("update_sound_source_preset_tags", {
      sourceId: "gm_basic",
      presetId: "flute",
      tags: [" Lead ", "lead", "warm"],
    });
  });

  it("echoes the input preset id when ok is true but preset_id is missing or malformed", async () => {
    core.invoke.mockResolvedValue({ ok: true, tags: ["lead", "warm"], issues: [] });
    await expect(updateSoundSourcePresetTags("gm_basic", "flute", [])).resolves.toEqual({
      ok: true,
      preset_id: "flute",
      tags: ["lead", "warm"],
      issues: [],
    });

    core.invoke.mockResolvedValue({ ok: true, preset_id: 42, tags: ["warm"], issues: [] });
    await expect(updateSoundSourcePresetTags("gm_basic", "flute", [])).resolves.toEqual({
      ok: true,
      preset_id: "flute",
      tags: ["warm"],
      issues: [],
    });
  });

  it("passes failure issues through and echoes the input preset id", async () => {
    const issues = [
      {
        code: "E_PRESET_NOT_FOUND",
        path: "gm_basic.source.json",
        message: "preset 'missing' not found in sound source 'gm_basic'",
        hint: "Pick a preset that exists in the manifest.",
      },
    ];
    core.invoke.mockResolvedValue({ ok: false, preset_id: "", tags: [], issues });

    await expect(updateSoundSourcePresetTags("gm_basic", "missing", ["warm"])).resolves.toEqual({
      ok: false,
      preset_id: "missing",
      tags: [],
      issues,
    });
  });

  it("degrades missing or malformed fields to a failed result", async () => {
    core.invoke.mockResolvedValue(null);
    await expect(updateSoundSourcePresetTags("gm_basic", "flute", [])).resolves.toEqual({
      ok: false,
      preset_id: "flute",
      tags: [],
      issues: [],
    });

    core.invoke.mockResolvedValue({ ok: "yes", preset_id: 7, tags: "warm", issues: "nope" });
    await expect(updateSoundSourcePresetTags("gm_basic", "flute", [])).resolves.toEqual({
      ok: false,
      preset_id: "flute",
      tags: [],
      issues: [],
    });

    core.invoke.mockResolvedValue({ ok: true, preset_id: "flute", tags: ["warm", 3, null], issues: [] });
    await expect(updateSoundSourcePresetTags("gm_basic", "flute", [])).resolves.toEqual({
      ok: true,
      preset_id: "flute",
      tags: ["warm"],
      issues: [],
    });
  });
});

describe("updateSoundSourceLicense", () => {
  it("invokes the license command with the contract payload and returns the payload", async () => {
    const payload = {
      ok: true,
      license_name: "CC0 1.0",
      license_url: "https://creativecommons.org/publicdomain/zero/1.0/",
      license_attribution: "Example author",
      commercial_use: "allowed",
      issues: [],
    };
    core.invoke.mockResolvedValue(payload);

    await expect(
      updateSoundSourceLicense("piano", {
        name: "CC0 1.0",
        url: "https://creativecommons.org/publicdomain/zero/1.0/",
        attribution: "Example author",
        commercial_use: "allowed",
      }),
    ).resolves.toEqual(payload);
    expect(core.invoke).toHaveBeenCalledWith("update_sound_source_license", {
      sourceId: "piano",
      licenseName: "CC0 1.0",
      licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
      licenseAttribution: "Example author",
      commercialUse: "allowed",
    });
  });

  it("passes failure issues through", async () => {
    const issues = [
      {
        code: "E_FORMAT_UNSUPPORTED",
        path: "",
        message: "license name must be 1-200 characters",
        hint: "Enter a license name.",
      },
    ];
    core.invoke.mockResolvedValue({
      ok: false,
      license_name: "",
      license_url: "",
      license_attribution: "",
      commercial_use: "",
      issues,
    });
    await expect(
      updateSoundSourceLicense("piano", {
        name: "",
        url: "",
        attribution: "",
        commercial_use: "allowed",
      }),
    ).resolves.toEqual({
      ok: false,
      license_name: "",
      license_url: "",
      license_attribution: "",
      commercial_use: "",
      issues,
    });
  });

  it("degrades missing or malformed fields to a failed empty result", async () => {
    core.invoke.mockResolvedValue(null);
    await expect(
      updateSoundSourceLicense("piano", {
        name: "x",
        url: "",
        attribution: "",
        commercial_use: "allowed",
      }),
    ).resolves.toEqual({
      ok: false,
      license_name: "",
      license_url: "",
      license_attribution: "",
      commercial_use: "",
      issues: [],
    });

    core.invoke.mockResolvedValue({
      ok: "yes",
      license_name: 3,
      license_url: null,
      license_attribution: [],
      commercial_use: false,
      issues: "nope",
    });
    await expect(
      updateSoundSourceLicense("piano", {
        name: "x",
        url: "",
        attribution: "",
        commercial_use: "allowed",
      }),
    ).resolves.toEqual({
      ok: false,
      license_name: "",
      license_url: "",
      license_attribution: "",
      commercial_use: "",
      issues: [],
    });
  });
});

function encodeHeader(header: unknown): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(header));
}

function buildContainer(
  header: unknown,
  payload: Uint8Array,
  options: { magic?: string; headerLength?: number; extraHeaderBytes?: Uint8Array } = {},
): Uint8Array {
  const headerBytes = options.extraHeaderBytes ?? encodeHeader(header);
  const out = new Uint8Array(8 + headerBytes.length + payload.length);
  out.set(new TextEncoder().encode(options.magic ?? "BTPR"), 0);
  new DataView(out.buffer).setUint32(4, options.headerLength ?? headerBytes.length, true);
  out.set(headerBytes, 8);
  out.set(payload, 8 + headerBytes.length);
  return out;
}

function pcmPayload(values: number[]): Uint8Array {
  const out = new Uint8Array(values.length * 2);
  const view = new DataView(out.buffer);
  values.forEach((value, index) => view.setInt16(index * 2, value, true));
  return out;
}

function validHeader(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    version: 1,
    ok: true,
    sample_rate: 44100,
    channels: 1,
    encoding: "i16le",
    frames: 3,
    tracks: [
      { track_id: "t_ok", ok: true, byte_length: 6, issues: [] },
      {
        track_id: "t_fail",
        ok: false,
        byte_length: 0,
        issues: [{ code: "E_SOURCE_NOT_FOUND", path: "", message: "missing source" }],
      },
    ],
    issues: [],
    ...overrides,
  };
}

describe("parseRenderContainer", () => {
  it("decodes BTPR v1 header, per-track status and little-endian i16 PCM", () => {
    const payload = pcmPayload([-32768, 0, 32767]);
    const bytes = buildContainer(validHeader(), payload);

    const result = parseRenderContainer(bytes);
    expect(result).toEqual({
      ok: true,
      sample_rate: 44100,
      channels: 1,
      encoding: "i16le",
      frames: 3,
      tracks: [
        { track_id: "t_ok", ok: true, pcm: new Int16Array([-32768, 0, 32767]), issues: [] },
        {
          track_id: "t_fail",
          ok: false,
          pcm: null,
          issues: [{ code: "E_SOURCE_NOT_FOUND", path: "", message: "missing source" }],
        },
      ],
      issues: [],
    });
  });

  it("accepts ArrayBuffer, Uint8Array and number[] byte views", () => {
    const bytes = buildContainer(validHeader(), pcmPayload([1, -2, 3]));
    expect(parseRenderContainer(bytes.buffer.slice(0) as ArrayBuffer).tracks[0].pcm).toEqual(
      new Int16Array([1, -2, 3]),
    );
    expect(parseRenderContainer(new Uint8Array(bytes)).tracks[0].pcm).toEqual(
      new Int16Array([1, -2, 3]),
    );
    expect(parseRenderContainer(Array.from(bytes)).tracks[0].pcm).toEqual(
      new Int16Array([1, -2, 3]),
    );
  });

  it("parses a top-level failure container with no payload", () => {
    const issue = {
      code: "E_RENDER_FAILED",
      path: "",
      message: "project is 720.0s long; project rendering is capped at 10 minutes",
      hint: "Shorten the project before rendering.",
    };
    const bytes = buildContainer(
      {
        version: 1,
        ok: false,
        sample_rate: 44100,
        channels: 1,
        encoding: "i16le",
        frames: 0,
        tracks: [],
        issues: [issue],
      },
      new Uint8Array(),
    );
    const result = parseRenderContainer(bytes);
    expect(result).toEqual({
      ok: false,
      sample_rate: 44100,
      channels: 1,
      encoding: "i16le",
      frames: 0,
      tracks: [],
      issues: [issue],
    });
  });

  it.each([
    ["invalid magic", () => buildContainer(validHeader(), pcmPayload([1, 2, 3]), { magic: "XXXX" })],
    ["truncated header length", () => buildContainer(validHeader(), pcmPayload([1, 2, 3]), { headerLength: 99999 })],
    ["truncated payload", () => buildContainer(validHeader(), pcmPayload([1, 2]))],
    ["unsupported version", () => buildContainer(validHeader({ version: 2 }), pcmPayload([1, 2, 3]))],
    ["wrong encoding", () => buildContainer(validHeader({ encoding: "f32le" }), pcmPayload([1, 2, 3]))],
    ["wrong sample rate", () => buildContainer(validHeader({ sample_rate: 48000 }), pcmPayload([1, 2, 3]))],
    [
      "byte_length sum mismatch",
      () =>
        buildContainer(
          validHeader({
            tracks: [{ track_id: "t_ok", ok: true, byte_length: 4, issues: [] }],
          }),
          pcmPayload([1, 2, 3]),
        ),
    ],
    [
      "ok track byte_length not matching frames",
      () =>
        buildContainer(
          validHeader({
            tracks: [{ track_id: "t_ok", ok: true, byte_length: 4, issues: [] }],
          }),
          pcmPayload([1, 2]),
        ),
    ],
    [
      "failed track with bytes",
      () =>
        buildContainer(
          validHeader({
            tracks: [
              { track_id: "t_ok", ok: true, byte_length: 6, issues: [] },
              {
                track_id: "t_fail",
                ok: false,
                byte_length: 2,
                issues: [{ code: "E_LOAD_FAILED", path: "", message: "bad" }],
              },
            ],
          }),
          new Uint8Array(8),
        ),
    ],
    [
      "ok=false with non-empty tracks",
      () =>
        buildContainer(
          validHeader({
            ok: false,
            frames: 0,
            issues: [{ code: "E_RENDER_FAILED", path: "", message: "failed" }],
          }),
          new Uint8Array(),
        ),
    ],
  ])("degrades to E_RENDER_FAILED for %s", (_label, build) => {
    const result = parseRenderContainer(build());
    expect(result.ok).toBe(false);
    expect(result.sample_rate).toBe(44100);
    expect(result.channels).toBe(1);
    expect(result.encoding).toBe("i16le");
    expect(result.frames).toBe(0);
    expect(result.tracks).toEqual([]);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]).toMatchObject({ code: "E_RENDER_FAILED", path: "" });
    expect(result.issues[0].message.length).toBeGreaterThan(0);
  });

  it("degrades truncated, non-UTF-8 and non-JSON headers without throwing", () => {
    expect(parseRenderContainer(new Uint8Array([0x42, 0x54])).ok).toBe(false);
    expect(parseRenderContainer(new Uint8Array(8)).ok).toBe(false);
    const invalidUtf8 = buildContainer(null, new Uint8Array(), {
      extraHeaderBytes: new Uint8Array([0xff, 0xfe]),
    });
    expect(parseRenderContainer(invalidUtf8).ok).toBe(false);
    const invalidJson = buildContainer(null, new Uint8Array(), {
      extraHeaderBytes: new TextEncoder().encode("{not json"),
    });
    expect(parseRenderContainer(invalidJson).ok).toBe(false);
  });
});

describe("renderProjectTracks", () => {
  it("invokes the render command with the JSON and decodes the returned ArrayBuffer", async () => {
    const container = buildContainer(validHeader(), pcmPayload([-1, 2, -3]));
    core.invoke.mockResolvedValue(container.buffer);

    const result = await renderProjectTracks('{"ppq":480}');
    expect(core.invoke).toHaveBeenCalledWith("render_project_tracks", { json: '{"ppq":480}' });
    expect(result.ok).toBe(true);
    expect(result.tracks[0].pcm).toEqual(new Int16Array([-1, 2, -3]));
  });

  it("degrades a malformed response to a failed render result", async () => {
    core.invoke.mockResolvedValue(null);
    const result = await renderProjectTracks("{}");
    expect(result.ok).toBe(false);
    expect(result.tracks).toEqual([]);
    expect(result.issues[0].code).toBe("E_RENDER_FAILED");
  });

  it("passes an invoke rejection up to the caller", async () => {
    core.invoke.mockRejectedValue(new Error("ipc failed"));
    await expect(renderProjectTracks("{}")).rejects.toThrow("ipc failed");
  });
});

describe("previewSoundSource", () => {
  it("invokes the preview command with sourceId/preset and returns the payload", async () => {
    const payload = {
      ok: true,
      mime: "audio/wav",
      audio_base64: "UklGRg==",
      issues: [],
    };
    core.invoke.mockResolvedValue(payload);

    await expect(previewSoundSource("synth_8bit", "square_lead")).resolves.toEqual(payload);
    expect(core.invoke).toHaveBeenCalledWith("preview_sound_source", {
      sourceId: "synth_8bit",
      preset: "square_lead",
    });
  });

  it("passes failure issues through", async () => {
    const issues = [
      {
        code: "E_PRESET_NOT_FOUND",
        path: "",
        message: "preset 'x' not found",
        hint: "Choose a preset listed in the manifest.",
      },
    ];
    core.invoke.mockResolvedValue({ ok: false, mime: "", audio_base64: "", issues });

    await expect(previewSoundSource("synth_8bit", "x")).resolves.toEqual({
      ok: false,
      mime: "",
      audio_base64: "",
      issues,
    });
  });

  it("degrades missing or malformed fields to a failed empty result", async () => {
    core.invoke.mockResolvedValue(null);
    await expect(previewSoundSource("synth_8bit", "square_lead")).resolves.toEqual({
      ok: false,
      mime: "",
      audio_base64: "",
      issues: [],
    });

    core.invoke.mockResolvedValue({ ok: "yes", mime: 3, audio_base64: [], issues: "nope" });
    await expect(previewSoundSource("synth_8bit", "square_lead")).resolves.toEqual({
      ok: false,
      mime: "",
      audio_base64: "",
      issues: [],
    });
  });
});

describe("openProjectFile", () => {
  it("opens a project through the native dialog and Rust reader", async () => {
    dialog.open.mockResolvedValue("/tmp/prj.json");
    core.invoke.mockResolvedValue('{"id":"prj"}');

    await expect(openProjectFile()).resolves.toEqual({
      path: "/tmp/prj.json",
      name: "prj.json",
      text: '{"id":"prj"}',
    });
    expect(dialog.open).toHaveBeenCalledWith({
      multiple: false,
      directory: false,
      filters: [PROJECT_FILTER],
    });
    expect(core.invoke).toHaveBeenCalledWith("load_project_file", { path: "/tmp/prj.json" });
  });

  it("returns null when the dialog is canceled", async () => {
    dialog.open.mockResolvedValue(null);

    await expect(openProjectFile()).resolves.toBeNull();
    expect(core.invoke).not.toHaveBeenCalled();
  });
});

describe("saveProjectFile", () => {
  it("saves through the validating Rust command", async () => {
    const report = { valid: true, errors: [], warnings: [] };
    dialog.save.mockResolvedValue("/tmp/prj.json");
    core.invoke.mockResolvedValue(report);

    await expect(saveProjectFile("{}", "prj.json")).resolves.toEqual({
      path: "/tmp/prj.json",
      report,
    });
    expect(dialog.save).toHaveBeenCalledWith({
      defaultPath: "prj.json",
      filters: [PROJECT_FILTER],
    });
    expect(core.invoke).toHaveBeenCalledWith("save_project_file", {
      path: "/tmp/prj.json",
      json: "{}",
    });
  });

  it("returns the E_ report without deciding what App does with it", async () => {
    const report = {
      valid: false,
      errors: [{ code: "E_PARSE", path: "/", message: "invalid JSON" }],
      warnings: [],
    };
    dialog.save.mockResolvedValue("/tmp/prj.json");
    core.invoke.mockResolvedValue(report);

    await expect(saveProjectFile("{}", "prj.json")).resolves.toEqual({
      path: "/tmp/prj.json",
      report,
    });
    expect(core.invoke).toHaveBeenCalledWith("save_project_file", {
      path: "/tmp/prj.json",
      json: "{}",
    });
  });

  it("appends .json only when the picked name has no extension", async () => {
    const report = { valid: true, errors: [], warnings: [] };
    dialog.save.mockResolvedValue("/tmp/project");
    core.invoke.mockResolvedValue(report);

    await expect(saveProjectFile("{}", "project.json")).resolves.toEqual({
      path: "/tmp/project.json",
      report,
    });
    expect(core.invoke).toHaveBeenCalledWith("save_project_file", {
      path: "/tmp/project.json",
      json: "{}",
    });
  });

  it("keeps an extension the user typed explicitly", async () => {
    const report = { valid: true, errors: [], warnings: [] };
    dialog.save.mockResolvedValue("/tmp/project.txt");
    core.invoke.mockResolvedValue(report);

    await expect(saveProjectFile("{}", "project.json")).resolves.toEqual({
      path: "/tmp/project.txt",
      report,
    });
  });

  it("returns null when the dialog is canceled", async () => {
    dialog.save.mockResolvedValue(null);

    await expect(saveProjectFile("{}", "prj.json")).resolves.toBeNull();
    expect(core.invoke).not.toHaveBeenCalled();
  });
});

describe("withJsonExtension", () => {
  it("appends .json to a name without an extension", () => {
    expect(withJsonExtension("/tmp/project")).toBe("/tmp/project.json");
    expect(withJsonExtension("C:\\tmp\\project")).toBe("C:\\tmp\\project.json");
  });

  it("keeps an existing extension of any kind", () => {
    expect(withJsonExtension("/tmp/project.json")).toBe("/tmp/project.json");
    expect(withJsonExtension("/tmp/project.txt")).toBe("/tmp/project.txt");
  });
});

describe("pickExportDirectory", () => {
  it("opens a native directory picker with a writable runtime scope", async () => {
    dialog.open.mockResolvedValue("/out");

    await expect(pickExportDirectory()).resolves.toBe("/out");
    expect(dialog.open).toHaveBeenCalledWith({
      directory: true,
      multiple: false,
      recursive: true,
    });
  });

  it("returns null when the directory dialog is canceled", async () => {
    dialog.open.mockResolvedValue(null);

    await expect(pickExportDirectory()).resolves.toBeNull();
  });
});

describe("saveSfxWav", () => {
  const wav = new Uint8Array([82, 73, 70, 70]);
  const target = "/picked/ui-sfx.wav";

  function enableTauri() {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  }

  function preflightMissing() {
    fs.lstat.mockRejectedValue(new Error("not found"));
    fs.exists.mockResolvedValue(false);
  }

  function saveSfx(wavBytes: Uint8Array) {
    return saveSfxWav(wavBytes, "Localized WAV");
  }

  it("disables browser save without opening a dialog or using writeFile", async () => {
    vi.stubGlobal("window", {});
    await expect(saveSfx(wav)).resolves.toEqual({
      status: "error",
      code: "E_SFX_EXPORT_UNAVAILABLE",
    });
    expect(dialog.save).not.toHaveBeenCalled();
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it("returns canceled without touching a file and rejects missing or non-WAV extensions", async () => {
    enableTauri();
    dialog.save
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce("/picked/effect.mp3")
      .mockResolvedValueOnce("/picked/no-extension");
    await expect(saveSfx(wav)).resolves.toEqual({ status: "cancelled" });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      await expect(saveSfx(wav)).resolves.toEqual({
        status: "error",
        code: "E_SFX_EXPORT_EXTENSION",
      });
    }
    expect(fs.lstat).not.toHaveBeenCalled();
    expect(fs.open).not.toHaveBeenCalled();
    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(fs.remove).not.toHaveBeenCalled();
  });

  it("maps save dialog failures to unavailable without a writer fallback", async () => {
    enableTauri();
    dialog.save.mockRejectedValue(new Error("dialog scope failure"));
    await expect(saveSfx(wav)).resolves.toMatchObject({
      status: "error",
      code: "E_SFX_EXPORT_UNAVAILABLE",
    });
    expect(fs.open).not.toHaveBeenCalled();
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it("classifies existing entries with lstat first and exists only after lstat rejects", async () => {
    enableTauri();
    dialog.save.mockResolvedValue(target);
    fs.lstat.mockResolvedValue({ isFile: true });
    await expect(saveSfx(wav)).resolves.toMatchObject({
      status: "error",
      code: "E_SFX_EXPORT_EXISTS",
    });
    expect(fs.exists).not.toHaveBeenCalled();
    expect(fs.open).not.toHaveBeenCalled();

    vi.clearAllMocks();
    enableTauri();
    dialog.save.mockResolvedValue(target);
    fs.lstat.mockResolvedValue({ isSymbolicLink: true });
    await expect(saveSfx(wav)).resolves.toMatchObject({
      status: "error",
      code: "E_SFX_EXPORT_EXISTS",
    });
    expect(fs.open).not.toHaveBeenCalled();
    expect(fs.remove).not.toHaveBeenCalled();

    vi.clearAllMocks();
    enableTauri();
    dialog.save.mockResolvedValue(target);
    fs.lstat.mockRejectedValue(new Error("dangling symlink or inaccessible"));
    fs.exists.mockResolvedValue(true);
    await expect(saveSfx(wav)).resolves.toMatchObject({
      status: "error",
      code: "E_SFX_EXPORT_EXISTS",
    });
    expect(fs.exists).toHaveBeenCalledWith(target);
    expect(fs.open).not.toHaveBeenCalled();
  });

  it("fails closed when the preflight cannot classify the target", async () => {
    enableTauri();
    dialog.save.mockResolvedValue(target);
    fs.lstat.mockRejectedValue(new Error("scope denied"));
    fs.exists.mockRejectedValue(new Error("scope denied"));

    await expect(saveSfx(wav)).resolves.toMatchObject({
      status: "error",
      code: "E_SFX_EXPORT_UNAVAILABLE",
    });
    expect(fs.open).not.toHaveBeenCalled();
    expect(fs.writeFile).not.toHaveBeenCalled();
    expect(fs.remove).not.toHaveBeenCalled();
  });

  it("creates a new WAV exclusively, writes all bytes and closes the handle", async () => {
    enableTauri();
    dialog.save.mockResolvedValue("/picked/ui-sfx.WAV");
    preflightMissing();
    const handle = { write: vi.fn(async (bytes: Uint8Array) => bytes.byteLength), close: vi.fn() };
    fs.open.mockResolvedValue(handle);

    await expect(saveSfx(wav)).resolves.toEqual({ status: "saved", filename: "ui-sfx.WAV" });
    expect(dialog.save).toHaveBeenCalledWith({
      defaultPath: "ui-sfx.wav",
      filters: [{ name: "Localized WAV", extensions: ["wav"] }],
    });
    expect(fs.open).toHaveBeenCalledWith("/picked/ui-sfx.WAV", { write: true, createNew: true });
    expect(handle.write).toHaveBeenCalledWith(wav);
    expect(handle.close).toHaveBeenCalledTimes(1);
    expect(fs.remove).not.toHaveBeenCalled();
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it("classifies a concurrent createNew conflict without inspecting platform error text", async () => {
    enableTauri();
    dialog.save.mockResolvedValue(target);
    fs.lstat
      .mockRejectedValueOnce(new Error("missing"))
      .mockResolvedValueOnce({ isSymbolicLink: true });
    fs.exists.mockResolvedValueOnce(false);
    fs.open.mockRejectedValue(new Error("opaque platform error"));

    await expect(saveSfx(wav)).resolves.toMatchObject({
      status: "error",
      code: "E_SFX_EXPORT_EXISTS",
    });
    expect(fs.lstat).toHaveBeenCalledTimes(2);
    expect(fs.open).toHaveBeenCalledWith(target, { write: true, createNew: true });
    expect(fs.remove).not.toHaveBeenCalled();
  });

  it("returns a writer failure when createNew fails and both checks find no entry", async () => {
    enableTauri();
    dialog.save.mockResolvedValue(target);
    fs.lstat.mockRejectedValue(new Error("not found"));
    fs.exists.mockResolvedValue(false);
    fs.open.mockRejectedValue(new Error("permission denied"));

    await expect(saveSfx(wav)).resolves.toMatchObject({
      status: "error",
      code: "E_SFX_EXPORT_FAILED",
    });
    expect(fs.lstat).toHaveBeenCalledTimes(2);
    expect(fs.exists).toHaveBeenCalledTimes(2);
    expect(fs.remove).not.toHaveBeenCalled();
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it("returns a writer failure when the post-create checks are themselves unavailable", async () => {
    enableTauri();
    dialog.save.mockResolvedValue(target);
    fs.lstat.mockRejectedValue(new Error("unclassified"));
    fs.exists.mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("scope denied"));
    fs.open.mockRejectedValue(new Error("opaque createNew failure"));

    await expect(saveSfx(wav)).resolves.toMatchObject({
      status: "error",
      code: "E_SFX_EXPORT_FAILED",
    });
    expect(fs.open).toHaveBeenCalledTimes(1);
    expect(fs.remove).not.toHaveBeenCalled();
  });

  it.each(["write", "short write", "close"] as const)(
    "closes and removes only its own new file after a %s failure",
    async (failure) => {
      enableTauri();
      dialog.save.mockResolvedValue(target);
      preflightMissing();
      const handle = {
        write:
          failure === "write"
            ? vi.fn().mockRejectedValue(new Error("disk full"))
            : failure === "short write"
              ? vi.fn().mockResolvedValue(wav.byteLength - 1)
              : vi.fn().mockResolvedValue(wav.byteLength),
        close:
          failure === "close"
            ? vi.fn().mockRejectedValueOnce(new Error("close failed")).mockResolvedValue(undefined)
            : vi.fn().mockResolvedValue(undefined),
      };
      fs.open.mockResolvedValue(handle);
      fs.remove.mockResolvedValue(undefined);

      await expect(saveSfx(wav)).resolves.toMatchObject({
        status: "error",
        code: "E_SFX_EXPORT_FAILED",
      });
      expect(handle.close).toHaveBeenCalledTimes(failure === "close" ? 2 : 1);
      expect(fs.remove).toHaveBeenCalledWith(target);
      expect(fs.writeFile).not.toHaveBeenCalled();
    },
  );

  it("reports cleanup failure with the path and never reports success", async () => {
    enableTauri();
    dialog.save.mockResolvedValue(target);
    preflightMissing();
    fs.open.mockResolvedValue({
      write: vi.fn().mockRejectedValue(new Error("disk full")),
      close: vi.fn().mockResolvedValue(undefined),
    });
    fs.remove.mockRejectedValue(new Error("scope denied"));

    await expect(saveSfx(wav)).resolves.toEqual({
      status: "error",
      code: "E_SFX_EXPORT_CLEANUP_FAILED",
      path: target,
    });
  });
});

describe("writeExportFiles", () => {
  it("rejects unsafe names before writing anything", async () => {
    await expect(
      writeExportFiles("/out", [{ name: "../evil.wav", data: new Uint8Array([1]) }]),
    ).rejects.toThrow('Refusing to write unsafe file name "../evil.wav".');
    expect(fs.writeFile).not.toHaveBeenCalled();
  });

  it("writes every file in the given order (stems before their manifest)", async () => {
    await writeExportFiles("/out", [
      { name: "a.stem.t1.wav", data: new Uint8Array([1, 2]) },
      { name: "a.stem.t2.wav", data: new Uint8Array([3]) },
      { name: "a.adaptive.json", data: new Uint8Array([4]) },
    ]);

    expect(pathApi.join).toHaveBeenNthCalledWith(1, "/out", "a.stem.t1.wav");
    expect(pathApi.join).toHaveBeenNthCalledWith(2, "/out", "a.stem.t2.wav");
    expect(pathApi.join).toHaveBeenNthCalledWith(3, "/out", "a.adaptive.json");
    expect(fs.writeFile).toHaveBeenNthCalledWith(1, "/out/a.stem.t1.wav", new Uint8Array([1, 2]));
    expect(fs.writeFile).toHaveBeenNthCalledWith(2, "/out/a.stem.t2.wav", new Uint8Array([3]));
    expect(fs.writeFile).toHaveBeenNthCalledWith(3, "/out/a.adaptive.json", new Uint8Array([4]));
  });

  it("stops on a failed stem and never reaches the manifest write", async () => {
    fs.writeFile
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("disk full"));

    await expect(
      writeExportFiles("/out", [
        { name: "a.stem.t1.wav", data: new Uint8Array([1]) },
        { name: "a.stem.t2.wav", data: new Uint8Array([2]) },
        { name: "a.adaptive.json", data: new Uint8Array([3]) },
      ]),
    ).rejects.toThrow("Could not write a.stem.t2.wav to /out: disk full");

    expect(fs.writeFile).toHaveBeenCalledTimes(2);
    expect(fs.writeFile).not.toHaveBeenCalledWith(
      "/out/a.adaptive.json",
      expect.anything(),
    );
  });
});
