import { describe, expect, it } from "vitest";

import {
  LANGUAGE_STORAGE_KEY,
  formatMessage,
  isLanguage,
  loadLanguage,
  saveLanguage,
  translate,
  type Language,
  type LanguageStorage,
  type TranslationKey,
} from "./i18n";

function memoryStorage(initial?: Record<string, string>): LanguageStorage & {
  data: Map<string, string>;
} {
  const data = new Map(Object.entries(initial ?? {}));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

const throwingStorage: LanguageStorage = {
  getItem: () => {
    throw new Error("storage unavailable");
  },
  setItem: () => {
    throw new Error("storage full");
  },
};

describe("loadLanguage", () => {
  it("defaults to English when nothing is stored", () => {
    expect(loadLanguage(memoryStorage())).toBe("en");
  });

  it("falls back to English for invalid stored values", () => {
    expect(loadLanguage(memoryStorage({ [LANGUAGE_STORAGE_KEY]: "fr" }))).toBe("en");
    expect(loadLanguage(memoryStorage({ [LANGUAGE_STORAGE_KEY]: "" }))).toBe("en");
  });

  it("returns English when storage throws", () => {
    expect(loadLanguage(throwingStorage)).toBe("en");
  });

  it("reads each supported language", () => {
    expect(loadLanguage(memoryStorage({ [LANGUAGE_STORAGE_KEY]: "zh-Hans" }))).toBe("zh-Hans");
    expect(loadLanguage(memoryStorage({ [LANGUAGE_STORAGE_KEY]: "zh-Hant" }))).toBe("zh-Hant");
  });
});

describe("saveLanguage", () => {
  it("round-trips through storage", () => {
    const storage = memoryStorage();
    saveLanguage("zh-Hant", storage);
    expect(storage.data.get(LANGUAGE_STORAGE_KEY)).toBe("zh-Hant");
    expect(loadLanguage(storage)).toBe("zh-Hant");
    saveLanguage("en", storage);
    expect(loadLanguage(storage)).toBe("en");
  });

  it("does not throw when storage is unavailable", () => {
    expect(() => saveLanguage("zh-Hans", throwingStorage)).not.toThrow();
  });
});

describe("translate", () => {
  it("keeps the original English strings", () => {
    expect(translate("en", "tabEdit")).toBe("Edit");
    expect(translate("en", "statusDemoLoaded")).toBe("Demo project loaded.");
    expect(translate("en", "subtitle")).toBe("Phase 1 · Project Shell");
  });

  it("translates key labels per language", () => {
    expect(translate("zh-Hans", "tabEdit")).toBe("编辑");
    expect(translate("zh-Hant", "tabEdit")).toBe("編輯");
    expect(translate("zh-Hans", "tabSettings")).toBe("设置");
    expect(translate("zh-Hant", "tabSettings")).toBe("設定");
    expect(translate("zh-Hans", "restore")).toBe("恢复");
    expect(translate("zh-Hant", "restore")).toBe("還原");
  });

  it("keeps the fixed music terms in English for Chinese", () => {
    expect(translate("zh-Hans", "factsLoop")).toBe("Loop");
    expect(translate("zh-Hant", "factsLoop")).toBe("Loop");
    expect(translate("zh-Hans", "velocityField")).toBe("Velocity");
    expect(translate("zh-Hant", "velocityField")).toBe("Velocity");
    expect(translate("zh-Hans", "fieldLoop")).toBe("Loop");
  });

  it("translates manual edit controls in all three languages", () => {
    expect(translate("en", "addTrack")).toBe("Add track");
    expect(translate("zh-Hans", "addTrack")).toBe("添加轨道");
    expect(translate("zh-Hant", "addTrack")).toBe("新增軌道");
    expect(translate("zh-Hans", "addBarTitle")).toContain("Loop");
    expect(translate("zh-Hant", "addBarTitle")).toContain("Loop");
    expect(translate("zh-Hans", "trackInstrumentLabel", { name: "Lead" })).toBe("Lead 乐器");
    expect(translate("zh-Hant", "trackInstrumentLabel", { name: "Lead" })).toBe("Lead 樂器");
  });

  it("replaces placeholders for counts, filenames, track names and paths", () => {
    expect(translate("zh-Hans", "aiNotice", { summary: "Tempo 120 → 130 BPM", warnings: 2 }))
      .toBe("AI 修改已应用：Tempo 120 → 130 BPM · 2 条警告。");
    expect(translate("zh-Hant", "statusLoaded", { name: "demo.json" }))
      .toBe("已載入 demo.json。");
    expect(translate("zh-Hans", "trackMuteLabel", { name: "Lead" })).toBe("Lead 静音");
    expect(translate("zh-Hant", "noteTitle", { name: "Lead", pitch: 64 }))
      .toBe("Lead · 音高 64");
    expect(translate("zh-Hans", "statusExportedToDir", { files: "a.wav + a.json", dir: "/tmp/out" }))
      .toBe("已导出 a.wav + a.json 至 /tmp/out。");
  });

  it("leaves unknown placeholders untouched", () => {
    expect(translate("en", "downloadFile", {})).toBe("Download {name}");
  });

  it("falls back for unknown keys at runtime", () => {
    expect(translate("zh-Hans", "missing.key" as TranslationKey)).toBe("missing.key");
  });

  it("falls back to English for an unsupported runtime language", () => {
    expect(translate("fr" as Language, "tabEdit")).toBe("Edit");
    expect(translate("fr" as Language, "missing.key" as TranslationKey)).toBe("missing.key");
  });
});

describe("isLanguage", () => {
  it("accepts only the supported language codes", () => {
    expect(isLanguage("en")).toBe(true);
    expect(isLanguage("zh-Hans")).toBe(true);
    expect(isLanguage("zh-Hant")).toBe(true);
    expect(isLanguage("fr")).toBe(false);
    expect(isLanguage("")).toBe(false);
    expect(isLanguage(null)).toBe(false);
    expect(isLanguage(undefined)).toBe(false);
  });
});

describe("formatMessage", () => {
  const tEn = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate("en", key, params);
  const tZh = (key: TranslationKey, params?: Record<string, string | number>) =>
    translate("zh-Hans", key, params);

  it("renders key messages in the current language", () => {
    expect(formatMessage(tEn, { key: "statusLoaded", params: { name: "demo.json" } })).toBe(
      "Loaded demo.json.",
    );
    expect(formatMessage(tZh, { key: "statusLoaded", params: { name: "demo.json" } })).toBe(
      "已加载 demo.json。",
    );
  });

  it("keeps raw messages unchanged", () => {
    expect(formatMessage(tZh, { raw: "boom" })).toBe("boom");
  });

  it("appends a translated suffix to raw messages", () => {
    expect(formatMessage(tEn, { raw: "issue", suffixKey: "retriedNote" })).toBe(
      "issue\n(Retried once with validation feedback.)",
    );
    expect(formatMessage(tZh, { raw: "issue", suffixKey: "retriedNote" })).toBe(
      "issue\n（已根据校验反馈重试一次。）",
    );
  });
});
