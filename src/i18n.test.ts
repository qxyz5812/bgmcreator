import { describe, expect, it } from "vitest";

import {
  LANGUAGE_STORAGE_KEY,
  LEGACY_LANGUAGE_STORAGE_KEY,
  LANGUAGES,
  formatMessage,
  isLanguage,
  loadLanguage,
  saveLanguage,
  translate,
  type Language,
  type LanguageStorage,
  type TranslationKey,
} from "./i18n";
import { AI_CREATE_PREFERENCE_GROUPS } from "./ai/preferences";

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
    expect(loadLanguage(memoryStorage({ [LANGUAGE_STORAGE_KEY]: "ja" }))).toBe("ja");
  });

  it("prefers the new storage key over the legacy key", () => {
    expect(
      loadLanguage(
        memoryStorage({
          [LANGUAGE_STORAGE_KEY]: "zh-Hant",
          [LEGACY_LANGUAGE_STORAGE_KEY]: "ja",
        }),
      ),
    ).toBe("zh-Hant");
  });

  it("falls back to the legacy key when the new key is missing", () => {
    expect(loadLanguage(memoryStorage({ [LEGACY_LANGUAGE_STORAGE_KEY]: "ja" }))).toBe("ja");
  });

  it("does not fall back when the new key exists with an invalid value", () => {
    expect(
      loadLanguage(
        memoryStorage({
          [LANGUAGE_STORAGE_KEY]: "fr",
          [LEGACY_LANGUAGE_STORAGE_KEY]: "ja",
        }),
      ),
    ).toBe("en");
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
    saveLanguage("ja", storage);
    expect(storage.data.get(LANGUAGE_STORAGE_KEY)).toBe("ja");
    expect(loadLanguage(storage)).toBe("ja");
  });

  it("does not throw when storage is unavailable", () => {
    expect(() => saveLanguage("zh-Hans", throwingStorage)).not.toThrow();
  });

  it("writes the new key and keeps the legacy key", () => {
    const storage = memoryStorage({ [LEGACY_LANGUAGE_STORAGE_KEY]: "ja" });
    saveLanguage("zh-Hans", storage);
    expect(storage.data.get(LANGUAGE_STORAGE_KEY)).toBe("zh-Hans");
    expect(storage.data.get(LEGACY_LANGUAGE_STORAGE_KEY)).toBe("ja");
  });
});

describe("translate", () => {
  it("keeps the original English strings", () => {
    expect(translate("en", "tabEdit")).toBe("Edit");
    expect(translate("en", "statusDemoLoaded")).toBe("Demo project loaded.");
    expect(translate("en", "subtitle")).toBe("Easily make music & SFX with prompts");
  });

  it("translates key labels per language", () => {
    expect(translate("zh-Hans", "tabEdit")).toBe("编辑");
    expect(translate("zh-Hant", "tabEdit")).toBe("編輯");
    expect(translate("zh-Hans", "tabSettings")).toBe("设置");
    expect(translate("zh-Hant", "tabSettings")).toBe("設定");
    expect(translate("zh-Hans", "restore")).toBe("恢复");
    expect(translate("zh-Hant", "restore")).toBe("還原");
  });

  it("translates the theme toggle in all three languages", () => {
    expect(translate("en", "theme")).toBe("Theme");
    expect(translate("zh-Hans", "theme")).toBe("主题");
    expect(translate("zh-Hant", "theme")).toBe("主題");
    expect(translate("en", "themeDark")).toBe("Dark");
    expect(translate("zh-Hans", "themeDark")).toBe("深色");
    expect(translate("zh-Hant", "themeDark")).toBe("深色");
    expect(translate("en", "themeLight")).toBe("Light");
    expect(translate("zh-Hans", "themeLight")).toBe("浅色");
    expect(translate("zh-Hant", "themeLight")).toBe("淺色");
  });

  it("translates the API format selector and provider note in all three languages", () => {
    expect(translate("en", "apiFormat")).toBe("API Format");
    expect(translate("zh-Hans", "apiFormat")).toBe("API 格式");
    expect(translate("zh-Hant", "apiFormat")).toBe("API 格式");
    expect(translate("en", "providerFormatOpenai")).toBe("OpenAI compatible");
    expect(translate("zh-Hans", "providerFormatOpenai")).toBe("OpenAI 兼容");
    expect(translate("zh-Hant", "providerFormatOpenai")).toBe("OpenAI 相容");
    expect(translate("en", "providerFormatAnthropic")).toBe("Anthropic");
    expect(translate("zh-Hans", "providerFormatAnthropic")).toBe("Anthropic");
    expect(translate("zh-Hant", "providerFormatAnthropic")).toBe("Anthropic");
    expect(translate("en", "providerFormatGemini")).toBe("Google Gemini");
    expect(translate("zh-Hans", "providerFormatGemini")).toBe("Google Gemini");
    expect(translate("zh-Hant", "providerFormatGemini")).toBe("Google Gemini");
    expect(translate("en", "providerStoredNote")).toContain("AI Create");
    expect(translate("en", "providerStoredNote")).toContain("AI Modify");
    expect(translate("en", "providerStoredNote")).toContain("Desktop only");
    expect(translate("zh-Hans", "providerStoredNote")).toContain("所有 AI 功能");
    expect(translate("zh-Hans", "providerStoredNote")).toContain("AI 创建");
    expect(translate("zh-Hans", "providerStoredNote")).toContain("AI 修改");
    expect(translate("zh-Hant", "providerStoredNote")).toContain("所有 AI 功能");
    expect(translate("zh-Hant", "providerStoredNote")).toContain("AI 創作");
    expect(translate("zh-Hant", "providerStoredNote")).toContain("AI 修改");
  });

  it("defines the v1.5 credential copy and provider note in all four languages", () => {
    const keys = [
      "credentialUnavailable",
      "credentialInvalid",
      "credentialSaveFailed",
      "credentialDeleteFailed",
      "credentialCleanupFailed",
    ] as const;
    for (const language of LANGUAGES) {
      for (const key of keys) {
        const text = translate(language, key);
        expect(text, `${language}:${key}`).not.toBe(key);
        expect(text, `${language}:${key}`).not.toBe("");
      }
      const note = translate(language, "providerStoredNote");
      expect(note, `${language}:providerStoredNote`).not.toBe("providerStoredNote");
      expect(note).not.toContain("{");
    }
    expect(translate("en", "providerStoredNote")).toContain("system credential store");
    expect(translate("en", "providerStoredNote")).toContain("browser local storage");
    expect(translate("zh-Hans", "providerStoredNote")).toContain("系统凭据存储");
    expect(translate("zh-Hans", "providerStoredNote")).toContain("浏览器本地存储");
    expect(translate("zh-Hant", "providerStoredNote")).toContain("系統認證儲存區");
    expect(translate("zh-Hant", "providerStoredNote")).toContain("瀏覽器本機儲存");
    expect(translate("ja", "providerStoredNote")).toContain("資格情報ストア");
    expect(translate("ja", "providerStoredNote")).toContain("ローカルストレージ");
    expect(translate("en", "credentialUnavailable")).toContain("this session only");
    expect(translate("zh-Hans", "credentialUnavailable")).toContain("本次会话");
    expect(translate("zh-Hant", "credentialUnavailable")).toContain("本次工作階段");
    expect(translate("ja", "credentialUnavailable")).toContain("今回のセッション");
    expect(translate("en", "credentialCleanupFailed")).toContain("plain-text");
    expect(translate("zh-Hans", "credentialDeleteFailed")).toContain("重试");
    expect(translate("ja", "credentialInvalid")).toContain("再入力");
  });

  it("defines the Sound Effects flow and every stable error shell in all four languages", () => {
    const keys: TranslationKey[] = [
      "tabSfx",
      "sfxHeading",
      "sfxDescriptionNote",
      "sfxDescription",
      "sfxDescriptionPlaceholder",
      "sfxDescriptionCount",
      "sfxCopyPrompt",
      "sfxPromptCopied",
      "sfxCopyFailed",
      "sfxGenerate",
      "sfxGenerating",
      "sfxManualNote",
      "sfxRecipe",
      "sfxRecipePlaceholder",
      "sfxValidateRender",
      "sfxRendering",
      "sfxRecipeReady",
      "sfxRecipeSummary",
      "sfxPreview",
      "sfxStopPreview",
      "sfxPreviewStarted",
      "sfxPreviewStopped",
      "sfxExportWav",
      "sfxSaving",
      "sfxSaveCancelled",
      "sfxSaved",
      "sfxPromptPreview",
      "sfxErrorInput",
      "sfxErrorProvider",
      "sfxErrorParse",
      "sfxErrorVersion",
      "sfxErrorShape",
      "sfxErrorRange",
      "sfxErrorInvariant",
      "sfxErrorRenderUnavailable",
      "sfxErrorRenderFailed",
      "sfxErrorPreviewUnavailable",
      "sfxErrorExportUnavailable",
      "sfxErrorExportExtension",
      "sfxErrorExportExists",
      "sfxErrorExportFailed",
      "sfxErrorExportCleanupFailed",
      "sfxErrorGeneric",
      "sfxPreviousResult",
      "sfxSaveDialogFilter",
      "sfxIssuePath",
      "sfxIssueRootPath",
      "sfxIssueUnknownField",
      "sfxIssueRequired",
      "sfxIssueExpectedNumber",
      "sfxIssueInteger",
      "sfxIssueFiniteNumber",
      "sfxIssueNumberRange",
      "sfxIssueGainRange",
      "sfxIssueExpectedLayer",
      "sfxIssueExpectedKind",
      "sfxIssueUnknownWaveform",
      "sfxIssueVersion",
      "sfxIssueExpectedArray",
      "sfxIssueExpectedObject",
      "sfxIssueEnvelope",
      "sfxIssueLayerEnd",
      "sfxIssueResponseObject",
      "sfxIssueLayerCount",
      "sfxIssueStartAtZero",
      "sfxIssueTotalDuration",
      "sfxIssueHintLabel",
      "sfxIssueDetailUnavailable",
    ];
    for (const language of LANGUAGES) {
      for (const key of keys) {
        const text = translate(language, key, { count: 1, path: "/picked/ui-sfx.wav" });
        expect(text, `${language}:${key}`).not.toBe(key);
        expect(text, `${language}:${key}`).not.toBe("");
      }
      expect(translate(language, "sfxErrorExportUnavailable")).toContain("E_SFX_EXPORT_UNAVAILABLE");
    }
    expect(translate("en", "tabSfx")).toBe("Sound Effects");
    expect(translate("zh-Hans", "tabSfx")).toBe("音效");
    expect(translate("zh-Hant", "tabSfx")).toBe("音效");
    expect(translate("ja", "tabSfx")).toBe("効果音");
    expect(LANGUAGES.map((language) => translate(language, "sfxSaveDialogFilter"))).toEqual([
      "WAV audio",
      "WAV 音频",
      "WAV 音訊",
      "WAV オーディオ",
    ]);
    expect(translate("en", "sfxErrorExportCleanupFailed", { path: "/picked/ui-sfx.wav" })).toContain(
      "/picked/ui-sfx.wav",
    );
  });

  it("defines the SFX quick preference, parameter editor, and waveform copy in all four languages", () => {
    const keys: TranslationKey[] = [
      "sfxPreferencesHeading",
      "sfxPreferencesNote",
      "sfxPreferenceClear",
      "sfxPreferenceGroupPurpose",
      "sfxPreferenceGroupStyles",
      "sfxPreferenceGroupMoods",
      "sfxPreferenceGroupTimbres",
      "sfxPreferenceGroupDuration",
      "sfxPreferenceGroupShapes",
      "sfxPrefPurposeHover",
      "sfxPrefPurposeClick",
      "sfxPrefPurposeConfirm",
      "sfxPrefPurposeCancel",
      "sfxPrefPurposeError",
      "sfxPrefPurposeNotification",
      "sfxPrefPurposeToggle",
      "sfxPrefPurposeSuccess",
      "sfxPrefPurposeFailure",
      "sfxPrefPurposeReward",
      "sfxPrefStyleChiptune",
      "sfxPrefStyleRetroElectronic",
      "sfxPrefStyleModernClean",
      "sfxPrefStyleSciFi",
      "sfxPrefStyleFantasy",
      "sfxPrefStyleCartoon",
      "sfxPrefStyleMinimal",
      "sfxPrefMoodFriendly",
      "sfxPrefMoodCheerful",
      "sfxPrefMoodGentle",
      "sfxPrefMoodCalm",
      "sfxPrefMoodTense",
      "sfxPrefMoodMysterious",
      "sfxPrefMoodVictory",
      "sfxPrefMoodPlayful",
      "sfxPrefTimbreWarm",
      "sfxPrefTimbreBright",
      "sfxPrefTimbreSoft",
      "sfxPrefTimbreDark",
      "sfxPrefTimbreCrisp",
      "sfxPrefTimbreAiry",
      "sfxPrefTimbreMetallic",
      "sfxPrefTimbreNoisy",
      "sfxPrefDurationTiny",
      "sfxPrefDurationShort",
      "sfxPrefDurationMedium",
      "sfxPrefDurationLong",
      "sfxPrefShapeRising",
      "sfxPrefShapeFalling",
      "sfxPrefShapeSteady",
      "sfxPrefShapePunchy",
      "sfxPrefShapeSoftFade",
      "sfxPrefShapeTail",
      "sfxParametersHeading",
      "sfxParametersDisabled",
      "sfxFieldSeed",
      "sfxFieldLayers",
      "sfxFieldLayer",
      "sfxFieldKind",
      "sfxKindTone",
      "sfxKindNoise",
      "sfxFieldWaveform",
      "sfxWaveformSine",
      "sfxWaveformTriangle",
      "sfxWaveformSquare",
      "sfxWaveformSawtooth",
      "sfxFieldStartMs",
      "sfxFieldDurationMs",
      "sfxFieldGain",
      "sfxFieldAttackMs",
      "sfxFieldReleaseMs",
      "sfxFieldLowpassHz",
      "sfxFieldLowpassEnable",
      "sfxFieldLowpassClear",
      "sfxFieldFrequencyStartHz",
      "sfxFieldFrequencyEndHz",
      "sfxAddToneLayer",
      "sfxAddNoiseLayer",
      "sfxRemoveLayer",
      "sfxMoveLayerUp",
      "sfxMoveLayerDown",
      "sfxFieldInvalidNumber",
      "sfxAutoValidating",
      "sfxWaveformEmpty",
      "sfxWaveformStale",
      "sfxWaveformLabel",
      "sfxWaveformLabelStale",
    ];
    for (const language of LANGUAGES) {
      for (const key of keys) {
        const text = translate(language, key, { duration: 20, n: 1 });
        expect(text, `${language}:${key}`).not.toBe(key);
        expect(text, `${language}:${key}`).not.toBe("");
      }
    }
    expect(translate("en", "sfxParametersDisabled")).toBe(
      "Validate the Recipe JSON before editing parameters.",
    );
    expect(translate("zh-Hans", "sfxParametersDisabled")).toBe("请先校验配方 JSON，再编辑参数。");
    expect(translate("zh-Hant", "sfxParametersDisabled")).toBe("請先驗證配方 JSON，再編輯參數。");
    expect(translate("ja", "sfxParametersDisabled")).toBe(
      "パラメータを編集する前にレシピ JSON を検証してください。",
    );
    expect(translate("en", "sfxWaveformLabel", { duration: 20 })).toContain("20 ms");
    expect(translate("en", "sfxWaveformLabelStale", { duration: 20 })).toContain("Previous result");
    expect(translate("ja", "sfxWaveformLabelStale", { duration: 20 })).toContain("前回の結果");
    expect(translate("en", "sfxWaveformLabel", { duration: 20 })).not.toContain("Read-only");
    expect(translate("en", "sfxWaveformEmpty")).not.toMatch(/read-only/i);
    expect(translate("zh-Hans", "sfxWaveformEmpty")).not.toContain("只读");
    expect(translate("zh-Hant", "sfxWaveformEmpty")).not.toContain("唯讀");
    expect(translate("ja", "sfxWaveformEmpty")).not.toContain("読み取り専用");

    expect(LANGUAGES.map((language) => translate(language, "sfxRecipeSummary", { duration: 210 }))).toEqual([
      "Ready · 210 ms",
      "就绪 · 210 毫秒",
      "就緒 · 210 毫秒",
      "準備完了 · 210 ms",
    ]);
    for (const language of LANGUAGES) {
      const summary = translate(language, "sfxRecipeSummary", { duration: 210 });
      expect(summary, language).not.toMatch(/layer|层|層|レイヤー/i);
    }
    for (const language of LANGUAGES) {
      expect(translate(language, "sfxIssueVersion"), language).toContain('"1.1"');
      expect(translate(language, "sfxIssueVersion"), language).not.toContain('"1.0"');
    }
    expect(translate("en", "sfxErrorInput")).toContain("valid preference");
    expect(translate("en", "sfxFieldLowpassHz")).toBe("Low-pass (Hz)");
    expect(translate("en", "sfxFieldLowpassEnable")).toBe("Enable low-pass");
    expect(translate("en", "sfxFieldLowpassClear")).toBe("Clear low-pass");
  });

  it("defines the SFX free-text preference labels, placeholders and accessible names in all four languages", () => {
    const fields = ["Style", "Mood", "Timbre", "Duration"] as const;
    const keys = fields.flatMap((field) => [
      `sfxPref${field}TextLabel`,
      `sfxPref${field}TextPlaceholder`,
      `sfxPref${field}TextAriaLabel`,
    ]) as TranslationKey[];
    expect(keys).toHaveLength(12);
    for (const language of LANGUAGES) {
      for (const key of keys) {
        const text = translate(language, key);
        expect(text, `${language}:${key}`).not.toBe(key);
        expect(text, `${language}:${key}`).not.toBe("");
      }
    }
    expect(LANGUAGES.map((language) => translate(language, "sfxPrefStyleTextLabel"))).toEqual([
      "Style details",
      "风格补充",
      "風格補充",
      "スタイルの補足",
    ]);
    expect(LANGUAGES.map((language) => translate(language, "sfxPrefStyleTextPlaceholder"))).toEqual([
      "e.g. warm but slightly mischievous",
      "例如：温暖但略带俏皮",
      "例如：溫暖但略帶俏皮",
      "例：温かみがあり、少し茶目っ気がある",
    ]);
    expect(LANGUAGES.map((language) => translate(language, "sfxPrefStyleTextAriaLabel"))).toEqual([
      "Style free-text details",
      "风格自由文本补充",
      "風格自由文本補充",
      "スタイルの自由入力補足",
    ]);
    expect(LANGUAGES.map((language) => translate(language, "sfxPrefMoodTextLabel"))).toEqual([
      "Mood details",
      "情绪补充",
      "情緒補充",
      "ムードの補足",
    ]);
    expect(LANGUAGES.map((language) => translate(language, "sfxPrefMoodTextPlaceholder"))).toEqual([
      "e.g. gently reassuring",
      "例如：温柔地令人安心",
      "例如：溫柔地令人安心",
      "例：やさしく安心させる感じ",
    ]);
    expect(LANGUAGES.map((language) => translate(language, "sfxPrefMoodTextAriaLabel"))).toEqual([
      "Mood free-text details",
      "情绪自由文本补充",
      "情緒自由文本補充",
      "ムードの自由入力補足",
    ]);
    expect(LANGUAGES.map((language) => translate(language, "sfxPrefTimbreTextLabel"))).toEqual([
      "Timbre details",
      "音色补充",
      "音色補充",
      "音色の補足",
    ]);
    expect(LANGUAGES.map((language) => translate(language, "sfxPrefTimbreTextPlaceholder"))).toEqual(
      [
        "e.g. glassy with a soft attack",
        "例如：清脆透明、起音柔和",
        "例如：清脆透明、起音柔和",
        "例：ガラスのように澄んでいて、アタックがやわらかい",
      ],
    );
    expect(LANGUAGES.map((language) => translate(language, "sfxPrefTimbreTextAriaLabel"))).toEqual([
      "Timbre free-text details",
      "音色自由文本补充",
      "音色自由文本補充",
      "音色の自由入力補足",
    ]);
    expect(LANGUAGES.map((language) => translate(language, "sfxPrefDurationTextLabel"))).toEqual([
      "Duration details",
      "时长补充",
      "時長補充",
      "長さの補足",
    ]);
    expect(LANGUAGES.map((language) => translate(language, "sfxPrefDurationTextPlaceholder"))).toEqual(
      ["e.g. about half a second", "例如：大约半秒", "例如：大約半秒", "例：0.5 秒くらい"],
    );
    expect(LANGUAGES.map((language) => translate(language, "sfxPrefDurationTextAriaLabel"))).toEqual([
      "Duration free-text details",
      "时长自由文本补充",
      "時長自由文本補充",
      "長さの自由入力補足",
    ]);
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

  it("translates the sound source import, conflict, delete and library copy in all languages", () => {
    expect(translate("en", "soundSourcesImportFile")).toBe("Import file");
    expect(translate("en", "soundSourcesImportFolder")).toBe("Import folder");
    expect(translate("zh-Hans", "soundSourcesImportFile")).toBe("导入文件");
    expect(translate("zh-Hans", "soundSourcesImportFolder")).toBe("导入文件夹");
    expect(translate("zh-Hant", "soundSourcesImportFile")).toBe("匯入檔案");
    expect(translate("zh-Hant", "soundSourcesImportFolder")).toBe("匯入資料夾");
    expect(translate("en", "importing")).toBe("Importing…");
    expect(translate("zh-Hans", "importing")).toBe("导入中…");
    expect(translate("zh-Hant", "importing")).toBe("匯入中…");
    expect(translate("en", "deleting")).toBe("Deleting…");
    expect(translate("zh-Hans", "deleting")).toBe("删除中…");
    expect(translate("zh-Hant", "deleting")).toBe("刪除中…");
    expect(translate("en", "soundSourcesImportSucceeded")).toBe("Sound source imported.");
    expect(translate("zh-Hans", "soundSourcesImportSucceeded")).toBe("音源已导入。");
    expect(translate("zh-Hant", "soundSourcesImportSucceeded")).toBe("音源已匯入。");
    expect(translate("en", "soundSourcesImportFailed")).toBe("Import failed.");
    expect(translate("zh-Hans", "soundSourcesImportFailed")).toBe("导入失败。");
    expect(translate("zh-Hant", "soundSourcesImportFailed")).toBe("匯入失敗。");
    expect(translate("zh-Hans", "soundSourcesImportError", { error: "boom" })).toBe(
      "导入失败：boom",
    );
    expect(translate("zh-Hant", "soundSourcesImportError", { error: "boom" })).toBe(
      "匯入失敗：boom",
    );
    expect(translate("en", "soundSourcesDeleteSucceeded")).toBe("Sound source deleted.");
    expect(translate("zh-Hans", "soundSourcesDeleteSucceeded")).toBe("音源已删除。");
    expect(translate("zh-Hant", "soundSourcesDeleteSucceeded")).toBe("音源已刪除。");
    expect(translate("en", "soundSourcesDeleteFailed")).toBe("Delete failed.");
    expect(translate("zh-Hans", "soundSourcesDeleteFailed")).toBe("删除失败。");
    expect(translate("zh-Hant", "soundSourcesDeleteFailed")).toBe("刪除失敗。");

    expect(translate("en", "comparisonNewer")).toBe("newer than existing");
    expect(translate("en", "comparisonOlder")).toBe("older than existing");
    expect(translate("en", "comparisonSame")).toBe("same as existing");
    expect(translate("en", "comparisonUnknown")).toBe("unknown (cannot compare)");
    expect(translate("zh-Hans", "comparisonNewer")).toBe("比现有更新");
    expect(translate("zh-Hant", "comparisonOlder")).toBe("比現有更舊");
    expect(translate("zh-Hans", "comparisonUnknown")).toBe("未知（无法比较）");
    expect(translate("zh-Hant", "comparisonUnknown")).toBe("未知（無法比較）");
    expect(
      translate("zh-Hans", "soundSourcesConflictExisting", {
        version: "1.0",
        files: 2,
        bytes: 12,
      }),
    ).toBe("现有：版本 1.0，2 个文件，12 字节");
    expect(
      translate("en", "soundSourcesDeleteFallback"),
    ).toContain("bass → triangle_bass");
    expect(translate("zh-Hans", "soundSourcesDeleteUndo")).toContain("撤销");
    expect(translate("zh-Hant", "soundSourcesDeleteUndo")).toContain("復原");
    expect(translate("en", "sourceBuiltin")).toBe("built-in");
    expect(translate("zh-Hans", "sourceBuiltin")).toBe("内置");
    expect(translate("zh-Hant", "sourceBuiltin")).toBe("內建");
    expect(
      translate("en", "sourceGroupSummary", { group: "GeneralUser GS", count: 2 }),
    ).toBe("GeneralUser GS · 2 source(s)");
    expect(
      translate("zh-Hans", "sourceGroupSummary", { group: "GeneralUser GS", count: 2 }),
    ).toBe("GeneralUser GS · 2 个音源");
    expect(
      translate("zh-Hant", "sourceGroupSummary", { group: "GeneralUser GS", count: 2 }),
    ).toBe("GeneralUser GS · 2 個音源");
    expect(
      translate("en", "sourceGroupToggleLabel", { group: "GeneralUser GS" }),
    ).toBe("Toggle GeneralUser GS group");
    expect(
      translate("zh-Hans", "sourceGroupToggleLabel", { group: "GeneralUser GS" }),
    ).toBe("展开或收起分组 GeneralUser GS");
    expect(
      translate("zh-Hant", "sourceGroupToggleLabel", { group: "GeneralUser GS" }),
    ).toBe("展開或收合分組 GeneralUser GS");
    expect(
      translate("en", "sourceMeta", {
        type: "sf2",
        version: "1.0.0",
        license: "CC0 1.0",
        count: 2,
      }),
    ).toBe("sf2 · 1.0.0 · license: CC0 1.0 · 2 preset(s)");
    expect(
      translate("zh-Hans", "sourceMeta", {
        type: "sf2",
        version: "1.0.0",
        license: "CC0 1.0",
        count: 2,
      }),
    ).toBe("sf2 · 1.0.0 · 许可证：CC0 1.0 · 2 个预设");
    expect(
      translate("zh-Hant", "sourceMeta", {
        type: "sf2",
        version: "1.0.0",
        license: "CC0 1.0",
        count: 2,
      }),
    ).toBe("sf2 · 1.0.0 · 授權：CC0 1.0 · 2 個預設");

    for (const language of ["en", "zh-Hans", "zh-Hant"] as Language[]) {
      const copy = `${translate(language, "soundSourcesScanPrefix")}sound-sources${translate(
        language,
        "soundSourcesScanSuffix",
      )}`;
      expect(copy).toContain("AppImage");
      expect(copy).toContain("macOS");
      expect(copy).toContain("<folder>/");
      expect(copy).toContain("<folder>.source.json");
      expect(copy).not.toContain("current project file");
      expect(copy).not.toContain("当前工程文件");
      expect(copy).not.toContain("目前專案檔案");
      expect(copy).not.toContain("sound source package");
      expect(copy).not.toContain("音源包");
    }
  });

  it("translates preview and tag edit labels in all three languages", () => {
    expect(translate("en", "preview")).toBe("Preview");
    expect(translate("en", "stop")).toBe("Stop");
    expect(translate("en", "previewing")).toBe("Previewing…");
    expect(translate("en", "edit")).toBe("Edit");
    expect(translate("en", "save")).toBe("Save");
    expect(translate("en", "cancel")).toBe("Cancel");
    expect(translate("en", "saving")).toBe("Saving…");
    expect(translate("zh-Hans", "preview")).toBe("试听");
    expect(translate("zh-Hans", "stop")).toBe("停止");
    expect(translate("zh-Hans", "previewing")).toBe("试听中…");
    expect(translate("zh-Hans", "edit")).toBe("编辑");
    expect(translate("zh-Hans", "save")).toBe("保存");
    expect(translate("zh-Hans", "cancel")).toBe("取消");
    expect(translate("zh-Hans", "saving")).toBe("保存中…");
    expect(translate("zh-Hant", "preview")).toBe("試聽");
    expect(translate("zh-Hant", "stop")).toBe("停止");
    expect(translate("zh-Hant", "previewing")).toBe("試聽中…");
    expect(translate("zh-Hant", "edit")).toBe("編輯");
    expect(translate("zh-Hant", "save")).toBe("儲存");
    expect(translate("zh-Hant", "cancel")).toBe("取消");
    expect(translate("zh-Hant", "saving")).toBe("儲存中…");

    expect(translate("en", "soundSourceTagsEmpty")).toBe("No tags");
    expect(translate("zh-Hans", "soundSourceTagsEmpty")).toBe("无标签");
    expect(translate("zh-Hant", "soundSourceTagsEmpty")).toBe("無標籤");
    expect(translate("en", "tagSuggestions")).toBe("Suggested tags");
    expect(translate("zh-Hans", "tagSuggestions")).toBe("推荐标签");
    expect(translate("zh-Hant", "tagSuggestions")).toBe("推薦標籤");
    expect(translate("en", "soundSourcePreviewFailed")).toBe("Preview failed.");
    expect(translate("zh-Hans", "soundSourcePreviewFailed")).toBe("试听失败。");
    expect(translate("zh-Hant", "soundSourcePreviewFailed")).toBe("試聽失敗。");
    expect(translate("en", "soundSourcePreviewError", { error: "boom" })).toBe(
      "Preview failed: boom",
    );
    expect(translate("zh-Hans", "soundSourcePreviewError", { error: "boom" })).toBe(
      "试听失败：boom",
    );
    expect(translate("zh-Hant", "soundSourcePreviewError", { error: "boom" })).toBe(
      "試聽失敗：boom",
    );
    expect(translate("en", "soundSourceTagsSaveFailed")).toBe("Could not save tags.");
    expect(translate("zh-Hans", "soundSourceTagsSaveFailed")).toBe("标签保存失败。");
    expect(translate("zh-Hant", "soundSourceTagsSaveFailed")).toBe("標籤儲存失敗。");
    expect(translate("en", "soundSourceTagsSaveError", { error: "boom" })).toBe(
      "Could not save tags: boom",
    );
    expect(translate("zh-Hans", "soundSourceTagsSaveError", { error: "boom" })).toBe(
      "标签保存失败：boom",
    );
    expect(translate("zh-Hant", "soundSourceTagsSaveError", { error: "boom" })).toBe(
      "標籤儲存失敗：boom",
    );

    expect(translate("en", "sourcePresetLabel", { name: "Piano" })).toBe("Piano preset");
    expect(translate("zh-Hans", "sourcePresetLabel", { name: "Piano" })).toBe("Piano 预设");
    expect(translate("zh-Hant", "sourcePresetLabel", { name: "Piano" })).toBe("Piano 預設");
    expect(translate("en", "sourcePreviewLabel", { name: "Piano" })).toBe("Preview Piano");
    expect(translate("zh-Hans", "sourcePreviewLabel", { name: "Piano" })).toBe("试听 Piano");
    expect(translate("zh-Hant", "sourcePreviewLabel", { name: "Piano" })).toBe("試聽 Piano");
    expect(translate("en", "sourcePreviewingLabel", { name: "Piano" })).toBe(
      "Previewing… Piano (cancel)",
    );
    expect(translate("zh-Hans", "sourcePreviewingLabel", { name: "Piano" })).toBe(
      "试听中… Piano（取消）",
    );
    expect(translate("zh-Hant", "sourcePreviewingLabel", { name: "Piano" })).toBe(
      "試聽中… Piano（取消）",
    );
    expect(translate("en", "sourceStopLabel", { name: "Piano" })).toBe("Stop Piano");
    expect(translate("zh-Hans", "sourceStopLabel", { name: "Piano" })).toBe("停止 Piano");
    expect(translate("zh-Hant", "sourceStopLabel", { name: "Piano" })).toBe("停止 Piano");
    expect(translate("en", "sourceDeleteLabel", { name: "Piano" })).toBe("Delete Piano");
    expect(translate("zh-Hans", "sourceDeleteLabel", { name: "Piano" })).toBe("删除 Piano");
    expect(translate("zh-Hant", "sourceDeleteLabel", { name: "Piano" })).toBe("刪除 Piano");
    expect(translate("en", "sourceEditLabel", { name: "Piano" })).toBe("Edit tags for Piano");
    expect(translate("zh-Hans", "sourceEditLabel", { name: "Piano" })).toBe("编辑 Piano 的标签");
    expect(translate("zh-Hant", "sourceEditLabel", { name: "Piano" })).toBe("編輯 Piano 的標籤");
    expect(translate("en", "sourceTagsInputLabel", { name: "Piano" })).toBe("Piano tags");
    expect(translate("zh-Hans", "sourceTagsInputLabel", { name: "Piano" })).toBe("Piano 标签");
    expect(translate("zh-Hant", "sourceTagsInputLabel", { name: "Piano" })).toBe("Piano 標籤");
  });

  it("translates AI Create preferred sound source labels in all three languages", () => {
    expect(translate("en", "preferredSoundSources")).toBe("Preferred sound sources");
    expect(translate("zh-Hans", "preferredSoundSources")).toBe("优先音源");
    expect(translate("zh-Hant", "preferredSoundSources")).toBe("優先音源");
    expect(translate("en", "preferredSoundSourcesNote")).toContain("up to 3 local sources");
    expect(translate("en", "preferredSoundSourcesNote")).toContain("offered to the AI first");
    expect(translate("en", "preferredSoundSourcesNote")).toContain("no other sources are added automatically");
    expect(translate("en", "preferredSoundSourcesNote")).toContain("final fallback");
    expect(translate("zh-Hans", "preferredSoundSourcesNote")).toBe(
      "勾选的音源会优先提供给 AI，此时不再自动补入其他音源。没有勾选时，会根据乐器偏好自动挑选最多 3 个本地音源；内置合成器始终作为最后的回退。",
    );
    expect(translate("zh-Hant", "preferredSoundSourcesNote")).toBe(
      "勾選的音源會優先提供給 AI，此時不再自動補入其他音源。沒有勾選時，會根據樂器偏好自動挑選最多 3 個本機音源；內建合成器始終作為最後的回退。",
    );
    expect(translate("zh-Hans", "preferredSoundSourcesNote")).not.toContain("手动选择的音源优先");
    expect(translate("ja", "preferredSoundSourcesNote")).toContain("優先的に提供");
    expect(translate("ja", "preferredSoundSourcesNote")).toContain("自動的に追加されません");
    expect(translate("ja", "preferredSoundSourcesNote")).toContain("最後のフォールバック");
    expect(translate("en", "noOptionalSoundSources")).toContain("only the built-in synth");
    expect(translate("zh-Hans", "noOptionalSoundSources")).toBe("未找到已导入的音源；仅提供内置音源。");
    expect(translate("zh-Hant", "noOptionalSoundSources")).toBe("找不到已匯入的音源；僅提供內建音源。");
    expect(translate("en", "soundSourcesLoading")).toBe("Loading sound sources…");
    expect(translate("zh-Hans", "soundSourcesLoading")).toBe("正在加载音源…");
    expect(translate("zh-Hant", "soundSourcesLoading")).toBe("正在載入音源…");
  });

  it("translates send-all-sources, large prompt warning and preset tag labels in all three languages", () => {
    expect(translate("en", "sendAllSources")).toBe("Send all sound sources and presets");
    expect(translate("zh-Hans", "sendAllSources")).toBe("发送全部音源与 preset");
    expect(translate("zh-Hant", "sendAllSources")).toBe("傳送全部音源與 preset");
    for (const language of ["en", "zh-Hans", "zh-Hant"] as Language[]) {
      const note = translate(language, "sendAllSourcesNote");
      expect(note).not.toBe("sendAllSourcesNote");
      expect(note).toContain("preset");
      expect(note).toContain("token");
    }
    expect(translate("en", "sendAllSourcesNote")).toContain("overriding manual and automatic source selection");
    expect(translate("en", "sendAllSourcesNote")).toContain("significantly increase token usage and wait time");
    expect(translate("zh-Hans", "sendAllSourcesNote")).toContain("覆盖手动与自动音源选择");
    expect(translate("zh-Hans", "sendAllSourcesNote")).toContain("显著增加 token 消耗与等待时间");
    expect(translate("zh-Hant", "sendAllSourcesNote")).toContain("覆蓋手動與自動音源選擇");
    expect(translate("zh-Hant", "sendAllSourcesNote")).toContain("顯著增加 token 消耗與等待時間");

    const params = { chars: 12345 };
    expect(translate("en", "largePromptWarning", params)).toBe(
      "Prompt is large (12345 characters); this may significantly increase token usage and wait time.",
    );
    expect(translate("zh-Hans", "largePromptWarning", params)).toBe(
      "提示词较大（12345 字符），可能显著增加 token 消耗和等待时间。",
    );
    expect(translate("zh-Hant", "largePromptWarning", params)).toBe(
      "提示詞較大（12345 字元），可能顯著增加 token 消耗與等待時間。",
    );

    expect(translate("en", "presetTagsLabel")).toBe("Preset tags");
    expect(translate("zh-Hans", "presetTagsLabel")).toBe("预设标签");
    expect(translate("zh-Hant", "presetTagsLabel")).toBe("預設標籤");
    expect(translate("en", "presetTagsEmpty")).toBe("No preset tags");
    expect(translate("zh-Hans", "presetTagsEmpty")).toBe("无预设标签");
    expect(translate("zh-Hant", "presetTagsEmpty")).toBe("無預設標籤");
    expect(translate("en", "presetTagsEdit")).toBe("Edit preset tags");
    expect(translate("zh-Hans", "presetTagsEdit")).toBe("编辑 preset 标签");
    expect(translate("zh-Hant", "presetTagsEdit")).toBe("編輯 preset 標籤");
    expect(translate("en", "presetTagsEditLabel", { name: "Piano" })).toBe("Edit preset tags for Piano");
    expect(translate("zh-Hans", "presetTagsEditLabel", { name: "Piano" })).toBe(
      "编辑 Piano 的 preset 标签",
    );
    expect(translate("zh-Hant", "presetTagsEditLabel", { name: "Piano" })).toBe(
      "編輯 Piano 的 preset 標籤",
    );
    expect(translate("en", "presetTagsInputLabel", { name: "Piano" })).toBe("Piano preset tags");
    expect(translate("zh-Hans", "presetTagsInputLabel", { name: "Piano" })).toBe("Piano 预设标签");
    expect(translate("zh-Hant", "presetTagsInputLabel", { name: "Piano" })).toBe("Piano 預設標籤");
    expect(translate("en", "presetTagsSaveFailed")).toBe("Could not save preset tags.");
    expect(translate("zh-Hans", "presetTagsSaveFailed")).toBe("预设标签保存失败。");
    expect(translate("zh-Hant", "presetTagsSaveFailed")).toBe("預設標籤儲存失敗。");
    expect(translate("en", "presetTagsSaveError", { error: "boom" })).toBe(
      "Could not save preset tags: boom",
    );
    expect(translate("zh-Hans", "presetTagsSaveError", { error: "boom" })).toBe(
      "预设标签保存失败：boom",
    );
    expect(translate("zh-Hant", "presetTagsSaveError", { error: "boom" })).toBe(
      "預設標籤儲存失敗：boom",
    );

    const addedKeys: TranslationKey[] = [
      "sendAllSources",
      "sendAllSourcesNote",
      "largePromptWarning",
      "presetTagsLabel",
      "presetTagsEmpty",
      "presetTagsEdit",
      "presetTagsEditLabel",
      "presetTagsInputLabel",
      "presetTagsSaveFailed",
      "presetTagsSaveError",
    ];
    for (const key of addedKeys) {
      for (const language of ["en", "zh-Hans", "zh-Hant"] as Language[]) {
        const text = translate(language, key, { chars: 1, name: "Piano", error: "x" });
        expect(text, `${language}:${key}`).not.toBe(key);
        expect(text, `${language}:${key}`).not.toBe("");
      }
    }
  });

  it("matches all fixed AI Create preference IDs and labels in the contract", () => {
    const expected = {
      instruments: [
        ["piano", "Piano", "钢琴", "鋼琴"],
        ["strings", "Strings", "弦乐", "弦樂"],
        ["flute", "Flute", "长笛", "長笛"],
        ["guitar", "Guitar", "吉他", "吉他"],
        ["bass", "Bass", "贝斯", "貝斯"],
        ["drums", "Drums / percussion", "鼓组 / 打击乐", "鼓組 / 打擊樂"],
        ["synth", "Synth", "合成器", "合成器"],
        ["brass", "Brass", "铜管", "銅管"],
        ["trumpet", "Trumpet", "小号", "小號"],
        ["violin", "Violin", "小提琴", "小提琴"],
        ["cello", "Cello", "大提琴", "大提琴"],
        ["harp", "Harp", "竖琴", "豎琴"],
      ],
      styles: [
        ["chiptune", "Chiptune / 8-bit", "芯片音乐 / 8-bit", "晶片音樂 / 8-bit"],
        ["jrpg", "JRPG", "日式 RPG", "日式 RPG"],
        ["orchestral", "Orchestral", "管弦乐", "管弦樂"],
        ["fantasy", "Fantasy", "奇幻", "奇幻"],
        ["ambient", "Ambient", "氛围", "氛圍"],
        ["jazz", "Jazz", "爵士", "爵士"],
        ["cinematic", "Cinematic", "电影感", "電影感"],
        ["electronic", "Electronic", "电子", "電子"],
      ],
      moods: [
        ["calm", "Calm", "平静", "平靜"],
        ["gentle", "Gentle", "温柔", "溫柔"],
        ["cheerful", "Cheerful", "欢快", "歡快"],
        ["tense", "Tense", "紧张", "緊張"],
        ["sad", "Sad", "悲伤", "悲傷"],
        ["mysterious", "Mysterious", "神秘", "神秘"],
        ["heroic", "Heroic", "英雄感", "英雄感"],
        ["dreamy", "Dreamy", "梦幻", "夢幻"],
      ],
      timbres: [
        ["warm", "Warm", "温暖", "溫暖"],
        ["bright", "Bright", "明亮", "明亮"],
        ["soft", "Soft", "柔和", "柔和"],
        ["dark", "Dark", "暗沉", "暗沉"],
        ["aggressive", "Aggressive", "凌厉", "凌厲"],
        ["lo-fi", "Lo-fi", "低保真", "低保真"],
        ["airy", "Airy", "空灵", "空靈"],
        ["metallic", "Metallic", "金属感", "金屬感"],
      ],
    } as const;
    const groupLabels = {
      instruments: ["Instruments", "乐器", "樂器"],
      styles: ["Styles", "风格", "風格"],
      moods: ["Moods", "情绪", "情緒"],
      timbres: ["Timbres", "音色", "音色"],
    } as const;
    const languages = ["en", "zh-Hans", "zh-Hant"] as const;

    expect(translate("en", "musicPreferences")).toBe("Music preferences");
    expect(translate("zh-Hans", "musicPreferences")).toBe("音乐偏好");
    expect(translate("zh-Hant", "musicPreferences")).toBe("音樂偏好");
    for (const group of Object.keys(expected) as (keyof typeof expected)[]) {
      expect(translate("en", AI_CREATE_PREFERENCE_GROUPS[group].labelKey)).toBe(groupLabels[group][0]);
      expect(translate("zh-Hans", AI_CREATE_PREFERENCE_GROUPS[group].labelKey)).toBe(groupLabels[group][1]);
      expect(translate("zh-Hant", AI_CREATE_PREFERENCE_GROUPS[group].labelKey)).toBe(groupLabels[group][2]);
      const actual = AI_CREATE_PREFERENCE_GROUPS[group].options.map((option) => [
        option.id,
        ...languages.map((language) => translate(language, option.labelKey)),
      ]);
      expect(actual).toEqual(expected[group]);
    }
    expect(Object.values(expected).flat()).toHaveLength(36);
  });

  it("uses the product subtitle and accurate add-bar copy in all languages", () => {
    expect(translate("zh-Hans", "subtitle")).toBe("用提示词，轻松做音乐与音效");
    expect(translate("zh-Hant", "subtitle")).toBe("用提示詞，輕鬆做音樂與音效");
    expect(translate("en", "addBarTitle")).toBe(
      "Appends one bar. A Loop that ends at the project end is extended with it.",
    );
    expect(translate("zh-Hans", "addBarTitle")).toBe(
      "在末尾追加 1 小节。结束于工程末尾的 Loop 会同步延长。",
    );
    expect(translate("zh-Hant", "addBarTitle")).toBe(
      "在末尾追加 1 小節。結束於專案末尾的 Loop 會同步延長。",
    );
  });

  it("keeps the full instrument label while the button uses the short one", () => {
    expect(translate("en", "changeInstrument")).toBe("Change instrument");
    expect(translate("en", "changeInstrumentShort")).toBe("Change");
    expect(translate("zh-Hans", "changeInstrument")).toBe("更改乐器");
    expect(translate("zh-Hans", "changeInstrumentShort")).toBe("更改");
    expect(translate("zh-Hant", "changeInstrument")).toBe("變更樂器");
    expect(translate("zh-Hant", "changeInstrumentShort")).toBe("變更");
  });

  it("translates the empty-track hint in all three languages", () => {
    expect(translate("en", "emptyTrackHint")).toBe(
      "This track is empty. Alt+click the grid to add a note.",
    );
    expect(translate("zh-Hans", "emptyTrackHint")).toBe(
      "这条轨道还没有音符。按住 Alt 点击网格即可添加音符。",
    );
    expect(translate("zh-Hant", "emptyTrackHint")).toBe(
      "這條軌道還沒有音符。按住 Alt 點擊網格即可新增音符。",
    );
  });

  it("translates piano roll help, multi-select counts and delete actions", () => {
    expect(translate("en", "rollHelp")).toBe(
      "Alt+click: add note · Drag: box select · Shift/Ctrl+click: toggle · Ctrl/Cmd+A: select all · Esc / right-click: clear · Click ruler: move playhead",
    );
    expect(translate("zh-Hans", "rollHelp")).toBe(
      "按住 Alt 点击：添加音符 · 拖动：框选 · Shift/Ctrl 点击：增减选择 · Ctrl/Cmd+A：全选 · Esc / 右键：取消选择 · 点击顶部标尺：移动播放头",
    );
    expect(translate("zh-Hant", "rollHelp")).toBe(
      "按住 Alt 點擊：新增音符 · 拖曳：框選 · Shift/Ctrl 點擊：增減選取 · Ctrl/Cmd+A：全選 · Esc / 右鍵：取消選取 · 點擊頂部標尺：移動播放頭",
    );
    expect(translate("en", "pause")).toBe("Pause");
    expect(translate("zh-Hans", "pause")).toBe("暂停");
    expect(translate("zh-Hant", "pause")).toBe("暫停");
    expect(translate("ja", "pause")).toBe("一時停止");
    expect(translate("en", "seekRulerTitle")).toBe("Click to move the playhead");
    expect(translate("zh-Hans", "seekRulerTitle")).toBe("点击定位播放头");
    expect(translate("zh-Hant", "seekRulerTitle")).toBe("點擊定位播放頭");
    expect(translate("ja", "seekRulerTitle")).toBe("クリックして再生位置を移動");
    expect(translate("en", "noteSelected")).toBe("1 note selected");
    expect(translate("zh-Hans", "noteSelected")).toBe("已选择 1 个音符");
    expect(translate("zh-Hant", "noteSelected")).toBe("已選取 1 個音符");
    expect(translate("en", "notesSelected", { count: 3 })).toBe("3 notes selected");
    expect(translate("zh-Hans", "notesSelected", { count: 3 })).toBe("已选择 3 个音符");
    expect(translate("zh-Hant", "notesSelected", { count: 3 })).toBe("已選取 3 個音符");
    expect(translate("en", "deleteNotes")).toBe("Delete notes");
    expect(translate("zh-Hans", "deleteNotes")).toBe("删除音符");
    expect(translate("zh-Hant", "deleteNotes")).toBe("刪除音符");
    expect(translate("en", "multiSelectHint")).toBe(
      "Drag any selected note to move them together. Delete or Backspace removes them.",
    );
    expect(translate("zh-Hans", "multiSelectHint")).toBe(
      "拖动任一选中音符可整体移动；按 Delete 或 Backspace 删除。",
    );
    expect(translate("zh-Hant", "multiSelectHint")).toBe(
      "拖曳任一選取音符可整體移動；按 Delete 或 Backspace 刪除。",
    );
    expect(translate("en", "addTrackFormHeading")).toBe("New track");
    expect(translate("zh-Hans", "addTrackFormHeading")).toBe("新建轨道");
    expect(translate("zh-Hant", "addTrackFormHeading")).toBe("新增軌道");
  });

  it("translates the AI Modify selection summary in all three languages", () => {
    const params = { count: 2, track: "Lead", trackId: "t_lead", fromBar: 2, toBar: 4 };
    expect(translate("en", "aiModifySelectionSummary", params)).toBe(
      'Selected notes: 2 note(s) on track "Lead" (t_lead) · bars 2–4 (exclusive end).',
    );
    expect(translate("zh-Hans", "aiModifySelectionSummary", params)).toBe(
      "选中音符：2 个 · 轨道“Lead”（t_lead）· 小节 2–4（终点不含）。",
    );
    expect(translate("zh-Hant", "aiModifySelectionSummary", params)).toBe(
      "已選取音符：2 個 · 軌道「Lead」（t_lead）· 小節 2–4（終點不含）。",
    );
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

  it("keeps the existing export labels and adds credits/FMOD keys in all languages", () => {
    expect(translate("en", "creditsLabel")).toBe("Credits: ");
    expect(translate("zh-Hans", "creditsLabel")).toBe("署名与许可：");
    expect(translate("zh-Hant", "creditsLabel")).toBe("署名與授權：");
    expect(translate("en", "exportFmod")).toBe("Export FMOD pack");
    expect(translate("zh-Hans", "exportFmod")).toBe("导出 FMOD 素材包");
    expect(translate("zh-Hant", "exportFmod")).toBe("匯出 FMOD 素材包");
    expect(translate("en", "fmodLabel")).toBe("FMOD pack: ");
    expect(translate("zh-Hans", "fmodLabel")).toBe("FMOD 素材包：");
    expect(translate("zh-Hant", "fmodLabel")).toBe("FMOD 素材包：");
    for (const language of ["en", "zh-Hans", "zh-Hant"] as Language[]) {
      expect(translate(language, "exportFmodTitle")).toContain("FMOD");
      expect(translate(language, "exportFmodTitle")).toContain(".fspro");
      expect(translate(language, "statusRenderingFmod")).not.toBe("statusRenderingFmod");
      expect(translate(language, "statusFmodExported", { count: 7 })).toContain("7");
      expect(
        translate(language, "statusFmodExportedToDir", { count: 7, dir: "/tmp/out" }),
      ).toContain("/tmp/out");
    }
  });

  it("translates the AI Create duration input labels in all three languages", () => {
    expect(translate("en", "specifyByDuration")).toBe("Specify by duration");
    expect(translate("zh-Hans", "specifyByDuration")).toBe("按时间输入");
    expect(translate("zh-Hant", "specifyByDuration")).toBe("以時間輸入");
    expect(translate("en", "fieldMinutes")).toBe("Minutes");
    expect(translate("zh-Hans", "fieldMinutes")).toBe("分钟");
    expect(translate("zh-Hant", "fieldMinutes")).toBe("分鐘");
    expect(translate("en", "fieldSeconds")).toBe("Seconds");
    expect(translate("zh-Hans", "fieldSeconds")).toBe("秒");
    expect(translate("zh-Hant", "fieldSeconds")).toBe("秒");
    expect(translate("en", "durationBarsResult", { bars: 8 })).toBe("= 8 bars");
    expect(translate("zh-Hans", "durationBarsResult", { bars: 8 })).toBe("= 8 小节");
    expect(translate("zh-Hant", "durationBarsResult", { bars: 8 })).toBe("= 8 小節");
    expect(translate("en", "durationMinuteUnit")).toBe("min");
    expect(translate("en", "durationSecondUnit")).toBe("s");
    expect(translate("zh-Hans", "durationMinuteUnit")).toBe("分");
    expect(translate("zh-Hans", "durationSecondUnit")).toBe("秒");
    expect(translate("zh-Hant", "durationMinuteUnit")).toBe("分");
    expect(translate("zh-Hant", "durationSecondUnit")).toBe("秒");
    expect(translate("ja", "durationMinuteUnit")).toBe("分");
    expect(translate("ja", "durationSecondUnit")).toBe("秒");
  });

  it("defines the v1.4 AI Create result, generation, copy and free-text keys in all four languages", () => {
    const keys: TranslationKey[] = [
      "fieldTimbres",
      "placeholderTimbres",
      "freeTextLabel",
      "generate",
      "requestingProvider",
      "generationLoaded",
      "generationAutoLoadFailed",
      "aiLoadFailed",
      "aiResult",
      "aiResultNote",
      "aiResultPlaceholder",
      "copyJson",
      "jsonCopied",
      "jsonCopyFailed",
    ];
    for (const language of LANGUAGES) {
      for (const key of keys) {
        const text = translate(language, key);
        expect(text, `${language}:${key}`).not.toBe(key);
        expect(text, `${language}:${key}`).not.toBe("");
      }
    }

    expect(translate("en", "generate")).toBe("Generate");
    expect(translate("zh-Hans", "generate")).toBe("生成");
    expect(translate("zh-Hant", "generate")).toBe("生成");
    expect(translate("ja", "generate")).toBe("生成");
    expect(translate("en", "requestingProvider")).toBe("Generating…");
    expect(translate("zh-Hans", "requestingProvider")).toBe("正在生成…");
    expect(translate("zh-Hant", "requestingProvider")).toBe("正在生成…");
    expect(translate("ja", "requestingProvider")).toBe("生成中…");
    expect(translate("en", "generationLoaded")).toBe(
      "Generation finished and the project was loaded.",
    );
    expect(translate("zh-Hans", "generationLoaded")).toBe("生成完成，已载入工程。");
    expect(translate("zh-Hant", "generationLoaded")).toBe("生成完成，已載入工程。");
    expect(translate("ja", "generationLoaded")).toBe(
      "生成が完了し、プロジェクトを読み込みました。",
    );
    expect(translate("en", "generationAutoLoadFailed")).toContain("could not be loaded automatically");
    expect(translate("zh-Hans", "generationAutoLoadFailed")).toContain("无法自动载入工程");
    expect(translate("zh-Hant", "generationAutoLoadFailed")).toContain("無法自動載入工程");
    expect(translate("ja", "generationAutoLoadFailed")).toContain("自動で読み込めませんでした");
    expect(translate("en", "aiResult")).toBe("AI result");
    expect(translate("zh-Hans", "aiResult")).toBe("AI 结果");
    expect(translate("zh-Hant", "aiResult")).toBe("AI 結果");
    expect(translate("ja", "aiResult")).toBe("AI の結果");
    expect(translate("en", "aiResultNote")).toContain("Generated results appear here");
    expect(translate("zh-Hans", "aiResultNote")).toContain("生成结果会显示在这里");
    expect(translate("zh-Hant", "aiResultNote")).toContain("生成結果會顯示在這裡");
    expect(translate("ja", "aiResultNote")).toContain("生成結果はここに表示されます");
    expect(translate("en", "copyJson")).toBe("Copy JSON");
    expect(translate("zh-Hans", "copyJson")).toBe("复制 JSON");
    expect(translate("zh-Hant", "copyJson")).toBe("複製 JSON");
    expect(translate("ja", "copyJson")).toBe("JSON をコピー");
    expect(translate("en", "fieldTimbres")).toBe("Timbres");
    expect(translate("zh-Hans", "fieldTimbres")).toBe("音色");
    expect(translate("zh-Hant", "fieldTimbres")).toBe("音色");
    expect(translate("ja", "fieldTimbres")).toBe("音色");
    expect(translate("en", "placeholderTimbres")).toBe("warm, bright, lo-fi");
    expect(translate("zh-Hans", "placeholderTimbres")).toBe("温暖、明亮、低保真");
    expect(translate("zh-Hant", "placeholderTimbres")).toBe("溫暖、明亮、低保真");
    expect(translate("ja", "placeholderTimbres")).toBe("温かい、明るい、ローファイ");

    const oldDevCopy = [
      "Generate with provider",
      "使用提供商生成",
      "使用供應商生成",
      "プロバイダーで生成",
      "Paste AI JSON",
      "粘贴 AI JSON",
      "貼上 AI JSON",
      "AI JSON を貼り付け",
      "Requesting AI provider",
      "正在请求 AI 提供商",
      "正在請求 AI 供應商",
      "AI プロバイダーにリクエスト中",
    ];
    for (const language of LANGUAGES) {
      for (const key of keys) {
        const text = translate(language, key);
        for (const old of oldDevCopy) {
          expect(text, `${language}:${key}`).not.toContain(old);
        }
      }
      expect(translate(language, "requestingProvider")).not.toContain("Requesting");
    }
    expect(translate("en", "generateWithProvider" as TranslationKey)).toBe("generateWithProvider");
    expect(translate("en", "pasteAiJson" as TranslationKey)).toBe("pasteAiJson");
    expect(translate("en", "placeholderPaste" as TranslationKey)).toBe("placeholderPaste");
  });

  it("defines every ui-feedback toast key and prefix in all four languages", () => {
    const keys: TranslationKey[] = [
      "toastSuccessPrefix",
      "toastFailurePrefix",
      "toastAiProjectGeneratedAndLoaded",
      "toastAiProjectLoaded",
      "toastSfxGenerated",
      "toastSfxRendered",
      "toastFailureProvider",
      "toastFailureParse",
      "toastFailureRecipeValidation",
      "toastFailureRecipeRender",
      "toastFailureProjectValidation",
      "toastFailureLoad",
      "toastFailureInput",
      "toastFailureGeneric",
    ];
    for (const language of LANGUAGES) {
      for (const key of keys) {
        const text = translate(language, key);
        expect(text, `${language}:${key}`).not.toBe(key);
        expect(text, `${language}:${key}`).not.toBe("");
        expect(text).not.toContain("{");
      }
    }
    expect(translate("en", "toastAiProjectGeneratedAndLoaded")).toBe(
      "AI project generated and loaded.",
    );
    expect(translate("zh-Hans", "toastAiProjectLoaded")).toBe("已载入 AI 工程。");
    expect(translate("zh-Hant", "toastAiProjectGeneratedAndLoaded")).toBe("已產生並載入 AI 工程。");
    expect(translate("ja", "toastSfxRendered")).toBe(
      "効果音を検証してレンダリングしました。",
    );
    expect(translate("en", "toastFailureProvider")).toContain("AI provider request failed");
    expect(translate("zh-Hans", "toastFailureProjectValidation")).toContain("工程未通过校验");
    expect(translate("zh-Hant", "toastFailureLoad")).toContain("無法載入專案");
    expect(translate("ja", "toastFailureGeneric")).toContain("操作に失敗しました");
    expect(translate("en", "toastSuccessPrefix")).toBe("Success: ");
    expect(translate("en", "toastFailurePrefix")).toBe("Failure: ");
  });

  it("falls back for unknown keys at runtime", () => {
    expect(translate("zh-Hans", "missing.key" as TranslationKey)).toBe("missing.key");
  });

  it("falls back to English for an unsupported runtime language", () => {
    expect(translate("fr" as Language, "tabEdit")).toBe("Edit");
    expect(translate("fr" as Language, "missing.key" as TranslationKey)).toBe("missing.key");
  });

  it("supports Japanese in the language list and translates the UI copy", () => {
    expect(LANGUAGES).toEqual(["en", "zh-Hans", "zh-Hant", "ja"]);

    expect(translate("ja", "language")).toBe("言語");
    expect(translate("ja", "tabEdit")).toBe("編集");
    expect(translate("ja", "tabAiCreate")).toBe("AI 作成");
    expect(translate("ja", "tabAiModify")).toBe("AI 修正");
    expect(translate("ja", "tabSounds")).toBe("音源");
    expect(translate("ja", "tabVersions")).toBe("バージョン");
    expect(translate("ja", "tabSettings")).toBe("設定");
    expect(translate("ja", "tabProject")).toBe("プロジェクト");

    expect(translate("ja", "theme")).toBe("テーマ");
    expect(translate("ja", "themeDark")).toBe("ダーク");
    expect(translate("ja", "themeLight")).toBe("ライト");
    expect(translate("ja", "subtitle")).toBe("プロンプトで手軽に音楽・効果音");

    expect(translate("ja", "statusDemoLoaded")).toBe("デモプロジェクトを読み込みました。");
    expect(translate("ja", "statusLoaded", { name: "demo.json" })).toBe("demo.json を読み込みました。");
    expect(translate("ja", "statusValidationFailed", { error: "boom" })).toBe(
      "検証に失敗しました：boom",
    );
    expect(translate("ja", "statusSaveFailed", { error: "boom" })).toBe("保存に失敗しました：boom");
    expect(translate("ja", "statusProjectHasErrors")).toBe(
      "プロジェクトにエラーがあります。何も保存されませんでした。",
    );
    expect(translate("ja", "validationPrompt")).toBe("「検証」を押して現在の JSON を確認してください。");

    expect(translate("ja", "emptyTrackHint")).toBe(
      "このトラックは空です。グリッドを Alt+クリックすると音符を追加できます。",
    );
    expect(translate("ja", "rollHelp")).toBe(
      "Alt+クリック：音符を追加 · ドラッグ：範囲選択 · Shift/Ctrl+クリック：選択を切り替え · Ctrl/Cmd+A：すべて選択 · Esc / 右クリック：選択解除 · ルーラーをクリック：再生位置を移動",
    );

    expect(translate("ja", "aiProviderHeading")).toBe("AI プロバイダー");
    expect(translate("ja", "apiFormat")).toBe("API 形式");
    expect(translate("ja", "providerFormatOpenai")).toBe("OpenAI 互換");
    expect(translate("ja", "providerFormatAnthropic")).toBe("Anthropic");
    expect(translate("ja", "providerFormatGemini")).toBe("Google Gemini");
    expect(translate("ja", "providerStoredNote")).toContain("AI 作成");
    expect(translate("ja", "providerStoredNote")).toContain("AI 修正");
    expect(translate("ja", "providerStoredNote")).toContain("デスクトップ専用");
    expect(translate("ja", "aiCreateHeading")).toBe("AI 作成");
    expect(translate("ja", "preferredSoundSources")).toBe("優先音源");
    expect(translate("ja", "preferredSoundSourcesNote")).toContain("最大 3 件");
    expect(translate("ja", "noOptionalSoundSources")).toBe(
      "インポート済みの音源が見つかりません。内蔵シンセのみ利用できます。",
    );
    expect(translate("ja", "sendAllSources")).toBe("すべての音源とプリセットを送信");
    expect(translate("ja", "sendAllSourcesNote")).toContain("プリセットタグ");
    expect(translate("ja", "sendAllSourcesNote")).toContain("トークン");
    expect(translate("ja", "largePromptWarning", { chars: 12345 })).toBe(
      "プロンプトが大きいです（12345 文字）。トークン消費と待ち時間が大幅に増える可能性があります。",
    );
    expect(translate("ja", "aiModifyHeading")).toBe("AI 修正");
    expect(
      translate("ja", "aiModifySelectionSummary", {
        count: 2,
        track: "Lead",
        trackId: "t_lead",
        fromBar: 2,
        toBar: 4,
      }),
    ).toBe('選択中の音符：2 個 · トラック "Lead"（t_lead）· 小節 2–4（終了は含みません）。');
    expect(translate("ja", "retriedNote")).toBe("（検証フィードバックで 1 回再試行しました。）");

    expect(translate("ja", "soundSourcesImportFile")).toBe("ファイルをインポート");
    expect(translate("ja", "soundSourcesImportFolder")).toBe("フォルダーをインポート");
    expect(translate("ja", "importing")).toBe("インポート中…");
    expect(translate("ja", "deleting")).toBe("削除中…");
    expect(translate("ja", "soundSourcesImportSucceeded")).toBe("音源をインポートしました。");
    expect(translate("ja", "soundSourcesDeleteError", { error: "boom" })).toBe(
      "削除に失敗しました：boom",
    );
    expect(translate("ja", "sourceMeta", { type: "sf2", version: "1.0.0", license: "CC0 1.0", count: 2 })).toBe(
      "sf2 · 1.0.0 · ライセンス：CC0 1.0 · プリセット 2 件",
    );
    expect(translate("ja", "sourceGroupSummary", { group: "GeneralUser GS", count: 2 })).toBe(
      "GeneralUser GS · 音源 2 件",
    );
    expect(translate("ja", "sourceBuiltin")).toBe("内蔵");
    expect(translate("ja", "preview")).toBe("試聴");
    expect(translate("ja", "previewing")).toBe("試聴中…");
    expect(translate("ja", "edit")).toBe("編集");
    expect(translate("ja", "save")).toBe("保存");
    expect(translate("ja", "saving")).toBe("保存中…");
    expect(translate("ja", "sourcePresetLabel", { name: "Piano" })).toBe("Piano のプリセット");
    expect(translate("ja", "sourcePreviewingLabel", { name: "Piano" })).toBe(
      "試聴中… Piano（キャンセル）",
    );
    expect(translate("ja", "presetTagsLabel")).toBe("プリセットタグ");
    expect(translate("ja", "presetTagsSaveError", { error: "boom" })).toBe(
      "プリセットタグを保存できませんでした：boom",
    );
    expect(
      translate("ja", "soundSourcesDeletePrompt", { name: "Piano", id: "piano_sf2" }),
    ).toContain("sound-sources");
    const scanCopy = `${translate("ja", "soundSourcesScanPrefix")}sound-sources${translate(
      "ja",
      "soundSourcesScanSuffix",
    )}`;
    expect(scanCopy).toContain("AppImage");
    expect(scanCopy).toContain("macOS");
    expect(scanCopy).toContain("<folder>/");
    expect(scanCopy).toContain("<folder>.source.json");

    expect(translate("ja", "versionsHeading")).toBe("バージョン");
    expect(translate("ja", "versionSaved")).toBe("バージョンを保存しました。");
    expect(translate("ja", "restore")).toBe("復元");
    expect(translate("ja", "delete")).toBe("削除");
    expect(translate("ja", "playbackHeading")).toBe("再生");
    expect(translate("ja", "playbackFailed", { error: "boom" })).toBe("再生に失敗しました：boom");
    expect(translate("ja", "playbackWarnings", { count: 2 })).toBe(
      "一部のトラックが無音です（警告 2 件）。",
    );

    expect(translate("ja", "addTrack")).toBe("トラックを追加");
    expect(translate("ja", "addTrackFormHeading")).toBe("新しいトラック");
    expect(translate("ja", "addBar")).toBe("小節を追加");
    expect(translate("ja", "addBarTitle")).toContain("ループ");
    expect(translate("ja", "cancel")).toBe("キャンセル");
    expect(translate("ja", "apply")).toBe("適用");
    expect(translate("ja", "changeInstrument")).toBe("楽器を変更");
    expect(translate("ja", "changeInstrumentShort")).toBe("変更");
    expect(translate("ja", "trackInstrumentLabel", { name: "Lead" })).toBe("Lead の楽器");
    expect(translate("ja", "trackMuteLabel", { name: "Lead" })).toBe("Lead をミュート");
    expect(translate("ja", "trackSoloLabel", { name: "Lead" })).toBe("Lead をソロ");
    expect(translate("ja", "trackVolumeLabel", { name: "Lead" })).toBe("Lead の音量");
    expect(translate("ja", "noteHeading")).toBe("音符");
    expect(translate("ja", "velocityField")).toBe("ベロシティ");
    expect(translate("ja", "noteVelocityLabel")).toBe("音符のベロシティ");
    expect(translate("ja", "noteSelected")).toBe("1 個の音符を選択中");
    expect(translate("ja", "notesSelected", { count: 3 })).toBe("3 個の音符を選択中");
    expect(translate("ja", "deleteNotes")).toBe("音符を削除");
    expect(translate("ja", "noteAriaLabel", { name: "Lead", pitch: 64, tick: 480 })).toBe(
      "Lead の音高 64、ティック 480",
    );
    expect(translate("ja", "noteTitle", { name: "Lead", pitch: 64 })).toBe("Lead · 音高 64");
    expect(translate("ja", "exportFmod")).toBe("FMOD パックを書き出す");
    expect(translate("ja", "exportFmodTitle")).toContain("FMOD");
    expect(translate("ja", "exportFmodTitle")).toContain(".fspro");
    expect(translate("ja", "statusFmodExported", { count: 7 })).toContain("7");
  });

  it("translates Japanese music preference labels", () => {
    expect(translate("ja", "musicPreferences")).toBe("音楽の好み");
    expect(translate("ja", "preferenceGroupInstruments")).toBe("楽器");
    expect(translate("ja", "preferenceGroupStyles")).toBe("スタイル");
    expect(translate("ja", "preferenceGroupMoods")).toBe("ムード");
    expect(translate("ja", "preferenceGroupTimbres")).toBe("音色");
    expect(translate("ja", "preferencePiano")).toBe("ピアノ");
    expect(translate("ja", "preferenceDrums")).toBe("ドラム / パーカッション");
    expect(translate("ja", "preferenceChiptune")).toBe("チップチューン / 8-bit");
    expect(translate("ja", "preferenceJrpg")).toBe("JRPG");
    expect(translate("ja", "preferenceCalm")).toBe("穏やか");
    expect(translate("ja", "preferenceTense")).toBe("緊迫");
    expect(translate("ja", "preferenceWarm")).toBe("温かい");
    expect(translate("ja", "preferenceMetallic")).toBe("メタリック");
    for (const group of Object.values(AI_CREATE_PREFERENCE_GROUPS)) {
      for (const option of group.options) {
        const text = translate("ja", option.labelKey);
        expect(text, option.id).not.toBe("");
        expect(text, option.id).not.toBe(option.labelKey);
      }
    }
  });
});

describe("isLanguage", () => {
  it("accepts only the supported language codes", () => {
    expect(isLanguage("en")).toBe(true);
    expect(isLanguage("zh-Hans")).toBe(true);
    expect(isLanguage("zh-Hant")).toBe(true);
    expect(isLanguage("ja")).toBe(true);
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

describe("edit page key, remove-bar, tooltip and triplet snap copy", () => {
  const keys: TranslationKey[] = [
    "keyLabel",
    "keyTonicLabel",
    "keyModeLabel",
    "keyTitle",
    "removeLastBar",
    "removeLastBarTitle",
    "removeLastBarConfirmTitle",
    "removeLastBarConfirmBody",
    "removeLastBarConfirmError",
    "pitchFieldTitle",
    "durationFieldTitle",
    "velocityFieldTitle",
    "snapTripletOption",
  ];

  it("defines every new key in all four languages", () => {
    for (const language of LANGUAGES) {
      for (const key of keys) {
        const text = translate(language, key);
        expect(text, `${language}:${key}`).not.toBe(key);
        expect(text, `${language}:${key}`).not.toBe("");
      }
    }
  });

  it("explains key editing, remove-last-bar and the field tooltips", () => {
    expect(translate("en", "keyTitle")).toContain("transposes pitched tracks");
    expect(translate("en", "keyTitle")).toContain("mode only updates");
    expect(translate("zh-Hans", "keyTitle")).toBe(
      "修改主音会把有音高的轨道整体移调到新调（含滑音；打击乐轨不移调），修改调式只改调性标记。",
    );
    expect(translate("zh-Hant", "keyTitle")).toBe(
      "修改主音會將有音高的軌道整體移調到新調（含滑音；打擊樂軌不移調），修改調式只改調性標記。",
    );
    expect(translate("ja", "keyTitle")).toContain("移調");
    expect(translate("ja", "keyTitle")).toContain("打楽器");

    for (const language of LANGUAGES) {
      expect(translate(language, "removeLastBarTitle"), `${language}:removeLastBarTitle`)
        .not.toHaveLength(0);
      expect(
        translate(language, "removeLastBarConfirmTitle"),
        `${language}:removeLastBarConfirmTitle`,
      ).not.toHaveLength(0);
      expect(
        translate(language, "removeLastBarConfirmBody"),
        `${language}:removeLastBarConfirmBody`,
      ).not.toHaveLength(0);
      expect(
        translate(language, "removeLastBarConfirmError"),
        `${language}:removeLastBarConfirmError`,
      ).not.toHaveLength(0);
    }
    expect(translate("en", "removeLastBar")).toBe("Remove last bar");
    expect(translate("zh-Hans", "removeLastBar")).toBe("删除末小节");
    expect(translate("zh-Hant", "removeLastBar")).toBe("刪除末小節");
    expect(translate("ja", "removeLastBar")).toBe("最後の小節を削除");
    expect(translate("en", "removeLastBarConfirmTitle")).toBe("Remove last bar?");
    expect(translate("zh-Hans", "removeLastBarConfirmTitle")).toBe("删除末小节？");
    expect(translate("zh-Hant", "removeLastBarConfirmTitle")).toBe("刪除末小節？");
    expect(translate("ja", "removeLastBarConfirmTitle")).toBe(
      "最後の小節を削除しますか？",
    );
    expect(translate("en", "removeLastBarConfirmBody")).toContain("notes");
    expect(translate("en", "removeLastBarConfirmBody")).toContain("chords");
    expect(translate("en", "removeLastBarConfirmBody")).toContain("sections");
    expect(translate("en", "removeLastBarConfirmBody")).toContain("Undo");
    expect(translate("zh-Hans", "removeLastBarConfirmBody")).toContain("撤销");
    expect(translate("zh-Hant", "removeLastBarConfirmBody")).toContain("復原");
    expect(translate("ja", "removeLastBarConfirmBody")).toContain("元に戻す");
    expect(translate("en", "removeLastBarConfirmError")).toContain("not removed");
    expect(translate("zh-Hans", "removeLastBarConfirmError")).toContain("未删除");
    expect(translate("zh-Hant", "removeLastBarConfirmError")).toContain("未刪除");
    expect(translate("ja", "removeLastBarConfirmError")).toContain("削除されていません");

    expect(translate("en", "pitchFieldTitle")).toContain("0–127");
    expect(translate("zh-Hans", "pitchFieldTitle")).toContain("0–127");
    expect(translate("zh-Hant", "pitchFieldTitle")).toContain("0–127");
    expect(translate("ja", "pitchFieldTitle")).toContain("0–127");

    for (const language of LANGUAGES) {
      const duration = translate(language, "durationFieldTitle");
      expect(duration, `${language}:durationFieldTitle`).toContain("480");
      expect(duration, `${language}:durationFieldTitle`).toContain("1/2");
      expect(duration, `${language}:durationFieldTitle`).toContain("1/3");
      expect(duration, `${language}:durationFieldTitle`).toContain("1/4");
      expect(translate(language, "velocityFieldTitle"), `${language}:velocityFieldTitle`)
        .toContain("1–127");
    }
    expect(translate("zh-Hans", "durationFieldTitle")).toContain("480 tick = 1 拍");
  });

  it("labels the 1/12 triplet snap option", () => {
    expect(translate("en", "snapTripletOption")).toBe("1/12 (triplet)");
    expect(translate("zh-Hans", "snapTripletOption")).toBe("1/12（三连音）");
    expect(translate("zh-Hant", "snapTripletOption")).toBe("1/12（三連音）");
    expect(translate("ja", "snapTripletOption")).toBe("1/12（三連符）");
  });
});

describe("version rename copy", () => {
  const keys: TranslationKey[] = ["renameVersion", "versionNameLabel"];

  it("defines every version rename key in all four languages", () => {
    for (const language of LANGUAGES) {
      for (const key of keys) {
        const text = translate(language, key);
        expect(text, `${language}:${key}`).not.toBe(key);
        expect(text, `${language}:${key}`).not.toBe("");
      }
    }
  });

  it("translates the rename button and input label", () => {
    expect(translate("en", "renameVersion")).toBe("Rename");
    expect(translate("zh-Hans", "renameVersion")).toBe("重命名");
    expect(translate("zh-Hant", "renameVersion")).toBe("重新命名");
    expect(translate("ja", "renameVersion")).toBe("名前を変更");
    expect(translate("en", "versionNameLabel")).toBe("Version name");
    expect(translate("zh-Hans", "versionNameLabel")).toBe("版本名称");
    expect(translate("zh-Hant", "versionNameLabel")).toBe("版本名稱");
    expect(translate("ja", "versionNameLabel")).toBe("バージョン名");
  });
});
