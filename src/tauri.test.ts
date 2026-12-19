import { beforeEach, describe, expect, it, vi } from "vitest";

const dialog = vi.hoisted(() => ({ open: vi.fn(), save: vi.fn() }));
const fs = vi.hoisted(() => ({ writeFile: vi.fn() }));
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
  fileName,
  importSoundSource,
  isSafeExportName,
  listSoundSources,
  openProjectFile,
  pickExportDirectory,
  saveProjectFile,
  validateJson,
  withJsonExtension,
  writeExportFiles,
} from "./tauri";

const PROJECT_FILTER = { name: "Project", extensions: ["json"] };

beforeEach(() => {
  vi.clearAllMocks();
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
          type: "synth",
          commercial_use: "allowed",
          presets: [{ id: "square_lead", name: "Square Lead" }],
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
});

describe("importSoundSource", () => {
  it("invokes the import command with the picked folder and returns the payload", async () => {
    const payload = {
      ok: true,
      directory: "/data/sound-sources",
      issues: [],
    };
    core.invoke.mockResolvedValue(payload);

    await expect(importSoundSource("/tmp/MyPack")).resolves.toEqual(payload);
    expect(core.invoke).toHaveBeenCalledWith("import_sound_source", {
      sourceDir: "/tmp/MyPack",
    });
  });

  it("keeps failure issues and passes them through", async () => {
    const issues = [
      {
        code: "E_FORMAT_UNSUPPORTED",
        path: "example.source.json",
        message: "resource path 'GM_Basic.sf2' does not exist in the package",
        hint: "把资源放进音源包。",
      },
    ];
    core.invoke.mockResolvedValue({ ok: false, directory: "/data/sound-sources", issues });

    await expect(importSoundSource("/tmp/Broken")).resolves.toEqual({
      ok: false,
      directory: "/data/sound-sources",
      issues,
    });
  });

  it("degrades missing or malformed fields to a failed empty result", async () => {
    core.invoke.mockResolvedValue(null);
    await expect(importSoundSource("/tmp/MyPack")).resolves.toEqual({
      ok: false,
      directory: "",
      issues: [],
    });

    core.invoke.mockResolvedValue({ ok: "yes", directory: 3, issues: "nope" });
    await expect(importSoundSource("/tmp/MyPack")).resolves.toEqual({
      ok: false,
      directory: "",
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
