import { describe, expect, it } from "vitest";

import { translate } from "./i18n";
import { comparisonLabel, formatConflictPrompt, formatDeletePrompt } from "./soundSources";
import type { SoundSourceImportConflict } from "./tauri";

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
