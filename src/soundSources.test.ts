import { describe, expect, it } from "vitest";

import { translate } from "./i18n";
import {
  TAG_SUGGESTIONS,
  addTagToInput,
  comparisonLabel,
  formatConflictPrompt,
  formatDeletePrompt,
  formatTagInput,
  groupSoundSources,
  initialPreset,
  parseTagInput,
  previewDataUrl,
} from "./soundSources";
import type { SoundSourceImportConflict, SoundSourceSummary } from "./tauri";

const tEn = translate.bind(null, "en");
const tZhHans = translate.bind(null, "zh-Hans");
const tZhHant = translate.bind(null, "zh-Hant");

const conflict: SoundSourceImportConflict = {
  name: "GeneralUser GS",
  folder: "GeneralUser GS",
  existing: { version: "1.9", file_count: 2, total_bytes: 1024 },
  incoming: { version: "1.10", file_count: 3, total_bytes: 2048 },
  comparison: "newer",
};

describe("comparisonLabel", () => {
  it("labels each comparison direction in all languages", () => {
    expect(comparisonLabel("newer", tEn)).toBe("newer than existing");
    expect(comparisonLabel("older", tEn)).toBe("older than existing");
    expect(comparisonLabel("same", tEn)).toBe("same as existing");
    expect(comparisonLabel("unknown", tEn)).toBe("unknown (cannot compare)");
    expect(comparisonLabel("newer", tZhHans)).toBe("比现有更新");
    expect(comparisonLabel("unknown", tZhHant)).toBe("未知（無法比較）");
    expect(comparisonLabel("something-else", tEn)).toBe("unknown (cannot compare)");
  });
});

describe("formatConflictPrompt", () => {
  it("shows name, folder, versions, counts, bytes, comparison and overwrite warning", () => {
    const text = formatConflictPrompt([conflict], tEn);
    expect(text).toContain("GeneralUser GS");
    expect(text).toContain("folder: GeneralUser GS");
    expect(text).toContain("Existing: version 1.9, 2 file(s), 1024 byte(s)");
    expect(text).toContain("New import: version 1.10, 3 file(s), 2048 byte(s)");
    expect(text).toContain("Comparison (new import vs existing): newer than existing");
    expect(text).toContain("cannot be undone");
  });

  it("degrades an empty existing version to the unknown label", () => {
    const text = formatConflictPrompt(
      [
        {
          ...conflict,
          existing: { version: "", file_count: 0, total_bytes: 0 },
          comparison: "unknown",
        },
      ],
      tZhHans,
    );
    expect(text).toContain("现有：版本 （未知），0 个文件，0 字节");
    expect(text).toContain("未知（无法比较）");
    expect(text).toContain("覆盖会替换已有文件夹与 manifest");
  });
});

describe("parseTagInput", () => {
  it("splits on commas, trims and ignores empty segments", () => {
    expect(parseTagInput("")).toEqual([]);
    expect(parseTagInput("  , ,")).toEqual([]);
    expect(parseTagInput("single")).toEqual(["single"]);
    expect(parseTagInput(" warm, bright , , lo-fi ")).toEqual(["warm", "bright", "lo-fi"]);
  });

  it("keeps duplicates so the backend can normalize them", () => {
    expect(parseTagInput("warm, Warm")).toEqual(["warm", "Warm"]);
  });
});

describe("formatTagInput", () => {
  it("joins tags with a comma and space", () => {
    expect(formatTagInput([])).toBe("");
    expect(formatTagInput(["warm", "piano"])).toBe("warm, piano");
  });
});

describe("addTagToInput", () => {
  it("appends suggestions without adding a leading separator to an empty draft", () => {
    expect(addTagToInput("", "piano")).toBe("piano");
    expect(addTagToInput("   ", "piano")).toBe("piano");
    expect(addTagToInput(" , ", "piano")).toBe("piano");
  });

  it("appends to existing tags and cleans a trailing separator", () => {
    expect(addTagToInput("warm", "piano")).toBe("warm, piano");
    expect(addTagToInput("warm, ", "piano")).toBe("warm, piano");
    expect(addTagToInput("warm, bright,", "piano")).toBe("warm, bright, piano");
  });

  it("does not duplicate an existing tag case-insensitively", () => {
    expect(addTagToInput("warm, Piano", "piano")).toBe("warm, Piano");
    expect(addTagToInput("warm, bright", "WARM")).toBe("warm, bright");
  });

  it("trims suggestion whitespace and ignores blank suggestions", () => {
    expect(addTagToInput("", "  piano  ")).toBe("piano");
    expect(addTagToInput("warm", "  piano  ")).toBe("warm, piano");
    expect(addTagToInput("warm, Piano", "  piano ")).toBe("warm, Piano");
    expect(addTagToInput("warm", "")).toBe("warm");
    expect(addTagToInput("warm", "   ")).toBe("warm");
  });

  it("offers the canonical English suggestion tags", () => {
    expect(TAG_SUGGESTIONS).toEqual([
      "piano",
      "strings",
      "brass",
      "woodwind",
      "synth",
      "drums",
      "bass",
      "pad",
      "lead",
      "warm",
      "bright",
      "soft",
      "dark",
      "orchestral",
      "chiptune",
      "ambient",
      "jazz",
      "cinematic",
    ]);
  });
});

describe("initialPreset", () => {
  const presets = [
    { id: "noise_perc", name: "Noise Percussion", tags: [] },
    { id: "square_lead", name: "Square Lead", tags: [] },
  ];

  it("prefers default_preset when it exists in presets", () => {
    expect(initialPreset({ default_preset: "square_lead", presets })).toBe("square_lead");
  });

  it("falls back to the first preset when default is missing or unknown", () => {
    expect(initialPreset({ default_preset: "", presets })).toBe("noise_perc");
    expect(initialPreset({ default_preset: "missing", presets })).toBe("noise_perc");
    expect(initialPreset({ default_preset: "", presets: [] })).toBe("");
  });
});

describe("previewDataUrl", () => {
  it("builds a base64 data URL from the returned wav mime and payload", () => {
    expect(previewDataUrl("audio/wav", "UklGRg==")).toBe("data:audio/wav;base64,UklGRg==");
    expect(previewDataUrl("audio/wav", "AAAA")).toBe("data:audio/wav;base64,AAAA");
    expect(previewDataUrl("  Audio/WAV ", "UklGRg==")).toBe(
      "data:audio/wav;base64,UklGRg==",
    );
  });

  it("rejects missing or malformed mime and base64 payloads", () => {
    expect(previewDataUrl("", "UklGRg==")).toBeNull();
    expect(previewDataUrl("   ", "UklGRg==")).toBeNull();
    expect(previewDataUrl("audio/wav;base64,", "UklGRg==")).toBeNull();
    expect(previewDataUrl("audio", "UklGRg==")).toBeNull();
    expect(previewDataUrl("audio/mpeg", "UklGRg==")).toBeNull();
    expect(previewDataUrl("audio/ogg", "UklGRg==")).toBeNull();
    expect(previewDataUrl("audio/wav", "")).toBeNull();
    expect(previewDataUrl("audio/wav", "not base64!")).toBeNull();
    expect(previewDataUrl("audio/wav", "abc")).toBeNull();
  });
});

describe("groupSoundSources", () => {
  function source(
    id: string,
    importGroup: string,
    builtin = false,
  ): SoundSourceSummary {
    return {
      id,
      name: id,
      version: "1.0.0",
      builtin,
      type: builtin ? "synth" : "sf2",
      license_name: "CC0 1.0",
      license_url: "",
      license_attribution: "",
      commercial_use: "unknown",
      tags: [],
      default_preset: "",
      import_group: importGroup,
      presets: [],
    };
  }

  it("keeps ungrouped and built-in sources as plain rows in original order", () => {
    const items = groupSoundSources([
      source("u1", ""),
      source("u2", ""),
      source("synth_8bit", "ignored", true),
    ]);
    expect(items).toEqual([
      { kind: "source", source: source("u1", "") },
      { kind: "source", source: source("u2", "") },
      { kind: "source", source: source("synth_8bit", "ignored", true) },
    ]);
  });

  it("inserts a group at its first appearance and collects all members in input order", () => {
    const items = groupSoundSources([
      source("a1", "GeneralUser GS"),
      source("u1", ""),
      source("b1", "Other Pack"),
      source("a2", "GeneralUser GS"),
      source("synth_8bit", "", true),
      source("b2", "Other Pack"),
      source("a3", "GeneralUser GS"),
    ]);
    expect(
      items.map((item) =>
        item.kind === "source"
          ? item.source.id
          : `${item.group}:${item.sources.map((member) => member.id).join(",")}`,
      ),
    ).toEqual([
      "GeneralUser GS:a1,a2,a3",
      "u1",
      "Other Pack:b1,b2",
      "synth_8bit",
    ]);
  });

  it("groups a built-in source with a non-empty group name as a plain row", () => {
    const items = groupSoundSources([
      source("a1", "Pack"),
      source("synth_8bit", "Pack", true),
      source("a2", "Pack"),
    ]);
    expect(items.map((item) => (item.kind === "source" ? item.source.id : item.group))).toEqual([
      "Pack",
      "synth_8bit",
    ]);
    const group = items[0];
    if (group.kind !== "group") throw new Error("expected a group");
    expect(group.sources.map((member) => member.id)).toEqual(["a1", "a2"]);
  });

  it("returns an empty list for no sources and treats empty group names as ungrouped", () => {
    expect(groupSoundSources([])).toEqual([]);
    const items = groupSoundSources([source("a", ""), source("b", "")]);
    expect(items.every((item) => item.kind === "source")).toBe(true);
  });
});

describe("formatDeletePrompt", () => {
  it("lists affected tracks and fallback/undo rules when the project references the source", () => {
    const text = formatDeletePrompt(
      { id: "piano", name: "Piano" },
      [
        { id: "t_lead", name: "Lead", sourceId: "piano" },
        { id: "t_bass", name: "Bass", sourceId: "piano" },
      ],
      tEn,
    );
    expect(text).toContain('Delete sound source "Piano" (piano)?');
    expect(text).toContain("Tracks in the current project using this source (2): Lead (t_lead), Bass (t_bass)");
    expect(text).toContain("bass → triangle_bass");
    expect(text).toContain("percussion → noise_perc");
    expect(text).toContain("square_lead");
    expect(text).toContain("Undo only restores the project references; the sound source files remain deleted.");
  });

  it("states the deletion is irreversible when there are no references", () => {
    const text = formatDeletePrompt({ id: "piano", name: "Piano" }, [], tZhHant);
    expect(text).toContain("刪除音源「Piano」（piano）？");
    expect(text).toContain("目前專案沒有軌道使用該音源。");
    expect(text).toContain("刪除音源檔案不可復原。");
    expect(text).not.toContain("回退");
  });
});
