import { describe, expect, it } from "vitest";

import { LANGUAGES, translate } from "./i18n";
import {
  SFX_PREFERENCE_GROUPS,
  buildSfxPreferencesSection,
  isSfxPreferenceSelected,
  normalizeSfxQuickPreferences,
  toggleSfxPreference,
  type SfxQuickPreferences,
} from "./sfxPreferences";

describe("SFX quick preferences definitions", () => {
  it("defines the six contract groups with 43 stable IDs in fixed order", () => {
    expect(SFX_PREFERENCE_GROUPS.map((group) => [group.id, group.multiple])).toEqual([
      ["purpose", false],
      ["styles", true],
      ["moods", true],
      ["timbres", true],
      ["duration", false],
      ["shapes", true],
    ]);
    expect(SFX_PREFERENCE_GROUPS.map((group) => group.id)).toEqual([
      "purpose",
      "styles",
      "moods",
      "timbres",
      "duration",
      "shapes",
    ]);
    const counts = SFX_PREFERENCE_GROUPS.map((group) => group.options.length);
    expect(counts).toEqual([10, 7, 8, 8, 4, 6]);
    expect(counts.reduce((sum, count) => sum + count, 0)).toBe(43);
    expect(SFX_PREFERENCE_GROUPS[0]!.options.map((option) => option.id)).toEqual([
      "hover",
      "click",
      "confirm",
      "cancel",
      "error",
      "notification",
      "toggle",
      "success",
      "failure",
      "reward",
    ]);
    expect(SFX_PREFERENCE_GROUPS[5]!.options.map((option) => option.id)).toEqual([
      "rising",
      "falling",
      "steady",
      "punchy",
      "soft_fade",
      "tail",
    ]);
  });

  it("defines every group and option label in all four languages", () => {
    for (const language of LANGUAGES) {
      for (const group of SFX_PREFERENCE_GROUPS) {
        const label = translate(language, group.labelKey);
        expect(label, `${language}:${group.labelKey}`).not.toBe(group.labelKey);
        expect(label).not.toBe("");
        for (const option of group.options) {
          const optionLabel = translate(language, option.labelKey);
          expect(optionLabel, `${language}:${group.id}:${option.id}`).not.toBe(option.labelKey);
          expect(optionLabel).not.toBe("");
        }
      }
    }
    expect(translate("en", "sfxPreferenceGroupPurpose")).toBe("Purpose");
    expect(translate("zh-Hans", "sfxPreferenceGroupShapes")).toBe("声音形态");
    expect(translate("ja", "sfxPreferenceGroupDuration")).toBe("長さ");
    expect(translate("en", "sfxPrefPurposeConfirm")).toBe("Confirm");
    expect(translate("ja", "sfxPrefDurationShort")).toContain("100–300 ms");
  });
});

describe("SFX quick preference normalization", () => {
  it("defaults to all groups empty and ignores malformed input", () => {
    expect(normalizeSfxQuickPreferences()).toEqual({
      purpose: "",
      styles: [],
      moods: [],
      timbres: [],
      duration: "",
      shapes: [],
    });
    const malformed = {
      purpose: "unknown",
      styles: "not-an-array",
      moods: [1, null, "gentle", "unknown"],
      timbres: { nope: true },
      duration: 42,
      shapes: null,
    } as unknown as SfxQuickPreferences;
    expect(normalizeSfxQuickPreferences(malformed)).toEqual({
      purpose: "",
      styles: [],
      moods: ["gentle"],
      timbres: [],
      duration: "",
      shapes: [],
    });
  });

  it("dedupes and orders multi-select IDs by the option table regardless of input order", () => {
    const normalized = normalizeSfxQuickPreferences({
      purpose: "confirm",
      styles: ["minimal", "chiptune", "minimal", "bogus"],
      moods: ["playful", "friendly"],
      timbres: ["crisp", "bright"],
      duration: "short",
      shapes: ["tail", "rising", "tail"],
    });
    expect(normalized).toEqual({
      purpose: "confirm",
      styles: ["chiptune", "minimal"],
      moods: ["friendly", "playful"],
      timbres: ["bright", "crisp"],
      duration: "short",
      shapes: ["rising", "tail"],
    });
  });

  it("keeps single-select groups single and cancellable, and multi-select toggleable", () => {
    let preferences: SfxQuickPreferences = normalizeSfxQuickPreferences();
    preferences = toggleSfxPreference(preferences, "purpose", "confirm");
    expect(normalizeSfxQuickPreferences(preferences).purpose).toBe("confirm");
    preferences = toggleSfxPreference(preferences, "purpose", "cancel");
    expect(normalizeSfxQuickPreferences(preferences).purpose).toBe("cancel");
    preferences = toggleSfxPreference(preferences, "purpose", "cancel");
    expect(normalizeSfxQuickPreferences(preferences).purpose).toBe("");
    preferences = toggleSfxPreference(preferences, "purpose", "not-an-option");
    expect(normalizeSfxQuickPreferences(preferences).purpose).toBe("");

    preferences = toggleSfxPreference(preferences, "styles", "minimal");
    preferences = toggleSfxPreference(preferences, "styles", "chiptune");
    expect(normalizeSfxQuickPreferences(preferences).styles).toEqual(["chiptune", "minimal"]);
    expect(isSfxPreferenceSelected(preferences, "styles", "chiptune")).toBe(true);
    preferences = toggleSfxPreference(preferences, "styles", "chiptune");
    expect(normalizeSfxQuickPreferences(preferences).styles).toEqual(["minimal"]);
    expect(isSfxPreferenceSelected(preferences, "styles", "chiptune")).toBe(false);
    expect(isSfxPreferenceSelected(preferences, "purpose", "cancel")).toBe(false);
  });

  it("builds the fixed soft-guidance section only for selected groups", () => {
    expect(buildSfxPreferencesSection()).toBe("");
    expect(buildSfxPreferencesSection(normalizeSfxQuickPreferences())).toBe("");
    expect(
      buildSfxPreferencesSection({ purpose: "confirm", styles: ["minimal", "chiptune"] }),
    ).toBe(
      "\n\n## Sound preferences\n" +
        "These quick selections are soft creative guidance only. They do not add JSON fields and must not loosen any field, range, or cross-field rule in the recipe output contract.\n" +
        "- purpose: confirm\n" +
        "- styles: chiptune, minimal",
    );
    const full = buildSfxPreferencesSection({
      shapes: ["tail", "rising"],
      duration: "short",
      timbres: ["crisp", "bright"],
      moods: ["friendly"],
      styles: ["minimal", "chiptune"],
      purpose: "confirm",
    });
    expect(full).toBe(
      "\n\n## Sound preferences\n" +
        "These quick selections are soft creative guidance only. They do not add JSON fields and must not loosen any field, range, or cross-field rule in the recipe output contract.\n" +
        "- purpose: confirm\n" +
        "- styles: chiptune, minimal\n" +
        "- moods: friendly\n" +
        "- timbres: bright, crisp\n" +
        "- duration: short\n" +
        "- shapes: rising, tail",
    );
  });
});
