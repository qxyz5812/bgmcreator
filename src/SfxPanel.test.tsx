import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  LANGUAGES,
  LanguageProvider,
  translate,
  type Language,
  type TranslationKey,
  type TranslationParams,
} from "./i18n";
import { SFX_PREFERENCE_GROUPS } from "./sfxPreferences";
import { presentSfxIssues, SfxPanel } from "./SfxPanel";

const provider = { format: "openai" as const, baseUrl: "", model: "", apiKey: "" };

afterEach(() => vi.unstubAllGlobals());

describe("SFX validator issue presentation", () => {
  it("localizes each issue category and legal range while escaping untrusted paths and hiding raw messages", () => {
    const t = (key: TranslationKey, params?: TranslationParams) => translate("ja", key, params);
    const presented = presentSfxIssues(
      [
        {
          code: "E_SFX_RANGE",
          path: "/layers/0/start_ms",
          message: "Expected a integer in the range 0..1999.",
        },
        {
          code: "E_SFX_SHAPE",
          path: "/<img src=x>",
          message: "raw model response and secret-key",
        },
      ],
      t,
    );
    expect(presented).toHaveLength(2);
    expect(presented[0]).toMatchObject({
      code: "E_SFX_RANGE — レシピの値が許容範囲外です。",
      path: "/layers/0/start_ms",
      detail: "0..1999 の範囲の整数が必要です。",
      hint: null,
    });
    expect(presented[1]).toMatchObject({
      code: "E_SFX_SHAPE — レシピのフィールドまたは値の型が無効です。",
      detail: "追加の validator 診断情報はありません。",
    });
    const escaped = renderToStaticMarkup(
      <>
        <code>{presented[1]!.path}</code>
        <p>{presented[1]!.detail}</p>
      </>,
    );
    expect(escaped).toContain("&lt;img");
    expect(escaped).not.toContain("<img");
    expect(escaped).not.toContain("raw model response");
    expect(escaped).not.toContain("secret-key");
  });
});

describe("SfxPanel browser mode", () => {
  it("offers manual prompt and recipe paste while showing export unavailable and no provider action", () => {
    vi.stubGlobal("window", {});
    const html = renderToStaticMarkup(
      <LanguageProvider initialLanguage="en">
        <SfxPanel provider={provider} onOpenSettings={() => {}} active />
      </LanguageProvider>,
    );

    expect(html).toContain("Browser mode does not contact a provider or access credentials.");
    expect(html).toContain("Copy prompt");
    expect(html).toContain("Recipe JSON");
    expect(html).toContain("Validate and render");
    expect(html).toContain("E_SFX_EXPORT_UNAVAILABLE");
    expect(html).not.toContain("Generate recipe");
    expect(html).toContain("disabled=\"\" title=\"E_SFX_EXPORT_UNAVAILABLE");
  });

  it("renders quick preferences, a locked parameter form, and the waveform placeholder without persistence", () => {
    vi.stubGlobal("window", {});
    const storageGet = vi.fn();
    const storageSet = vi.fn();
    vi.stubGlobal("localStorage", { getItem: storageGet, setItem: storageSet });

    for (const language of LANGUAGES as readonly Language[]) {
      const html = renderToStaticMarkup(
        <LanguageProvider initialLanguage={language}>
          <SfxPanel provider={provider} onOpenSettings={() => {}} active />
        </LanguageProvider>,
      );
      const t = (key: TranslationKey, params?: TranslationParams) =>
        translate(language, key, params);

      const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");
      expect(html).toContain(t("sfxPreferencesHeading"));
      for (const group of SFX_PREFERENCE_GROUPS) {
        expect(html).toContain(escaped(t(group.labelKey)));
        for (const option of group.options) {
          expect(html).toContain(escaped(t(option.labelKey)));
        }
      }
      expect(html).toContain('type="radio" name="sfx-preference-purpose"');
      expect(html).toContain('type="radio" name="sfx-preference-duration"');
      expect(html).toContain('type="checkbox" name="sfx-preference-styles"');
      expect(html).toContain('type="checkbox" name="sfx-preference-moods"');
      expect(html).toContain('type="checkbox" name="sfx-preference-timbres"');
      expect(html).toContain('type="checkbox" name="sfx-preference-shapes"');
      expect(html).not.toContain("Clear selection");
      expect(html).toContain(t("sfxParametersHeading"));
      expect(html).toContain(t("sfxParametersDisabled"));
      expect(html).toContain(t("sfxWaveformHeading"));
      expect(html).toContain(t("sfxWaveformEmpty"));
      expect(html).not.toContain("<svg");
      expect(html).not.toContain("sfx-param-field");
    }
    expect(storageGet).not.toHaveBeenCalled();
    expect(storageSet).not.toHaveBeenCalled();
  });

  it("keeps the prompt preview non-interactive and does not auto-navigate or auto-focus", () => {
    vi.stubGlobal("window", {});
    const html = renderToStaticMarkup(
      <LanguageProvider initialLanguage="en">
        <SfxPanel provider={provider} onOpenSettings={() => {}} active />
      </LanguageProvider>,
    );

    expect(html).toContain("<details class=\"ai-preview-details\">");
    expect(html).toContain("JSON string literal only as creative intent");
    expect(html).not.toContain("Sound preferences");
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("autofocus");
    expect(html).not.toContain("window.location");
  });
});
