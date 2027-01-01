import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import sfxPanelSource from "./SfxPanel.tsx?raw";

import {
  LANGUAGES,
  LanguageProvider,
  translate,
  type Language,
  type TranslationKey,
  type TranslationParams,
} from "./i18n";
import { SFX_PREFERENCE_GROUPS, SFX_PREFERENCE_TEXT_FIELDS } from "./sfxPreferences";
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
      expect(html).not.toContain("<figcaption");
      expect(html).toContain(t("sfxWaveformEmpty"));
      expect(html).not.toContain("<svg");
      expect(html).not.toContain("sfx-param-field");
    }
    expect(storageGet).not.toHaveBeenCalled();
    expect(storageSet).not.toHaveBeenCalled();
  });

  it("renders one single-line free-text input for style, mood, timbre and duration only", () => {
    vi.stubGlobal("window", {});
    const textGroups = Object.keys(SFX_PREFERENCE_TEXT_FIELDS);
    expect(textGroups).toEqual(["styles", "moods", "timbres", "duration"]);

    for (const language of LANGUAGES as readonly Language[]) {
      const html = renderToStaticMarkup(
        <LanguageProvider initialLanguage={language}>
          <SfxPanel provider={provider} onOpenSettings={() => {}} active />
        </LanguageProvider>,
      );
      const t = (key: TranslationKey, params?: TranslationParams) =>
        translate(language, key, params);
      const escaped = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

      const textInputs = html.match(/<input type="text"/g) ?? [];
      expect(textInputs).toHaveLength(4);
      expect((html.match(/maxLength="200"/g) ?? []).length).toBe(4);
      expect((html.match(/<textarea/g) ?? []).length).toBe(2);

      const fieldsets = html.split("<fieldset").slice(1);
      for (const group of SFX_PREFERENCE_GROUPS) {
        const fieldset = fieldsets.find((part) =>
          part.includes(`<legend>${escaped(t(group.labelKey))}</legend>`),
        );
        expect(fieldset, `${language}:${group.id}`).toBeDefined();
        const textField = SFX_PREFERENCE_TEXT_FIELDS[group.id];
        if (!textField) {
          expect(fieldset).not.toContain('type="text"');
          expect(fieldset).not.toContain("maxLength");
          continue;
        }
        expect(fieldset).toContain('type="text"');
        expect(fieldset).toContain('maxLength="200"');
        expect(fieldset).toContain(escaped(t(textField.labelKey)));
        expect(fieldset).toContain(`placeholder="${escaped(t(textField.placeholderKey))}"`);
        expect(fieldset).toContain(`aria-label="${escaped(t(textField.ariaLabelKey))}"`);
        expect((fieldset!.match(/<input type="text"/g) ?? []).length).toBe(1);
      }
    }
  });

  it("keeps free-text preferences in panel memory and away from recipe, render and storage", () => {
    function slice(source: string, start: string, end: string): string {
      const from = source.indexOf(start);
      const to = source.indexOf(end, from + start.length);
      expect(from).toBeGreaterThanOrEqual(0);
      expect(to).toBeGreaterThan(from);
      return source.slice(from, to);
    }

    const setTextBody = slice(sfxPanelSource, "function setPreferenceText", "async function copyPrompt");
    expect(setTextBody).toContain("setPreferenceTexts");
    expect(setTextBody).not.toMatch(/recipeText|description|setBusy|setResult|session\(|schedule|render|localStorage/);

    expect(sfxPanelSource).not.toContain("localStorage");
    expect(sfxPanelSource).not.toContain("sessionStorage");
    expect(sfxPanelSource).toContain("const quickPreferences: SfxQuickPreferences = { ...preferences, ...preferenceTexts };");
    expect(sfxPanelSource).toContain("buildSfxPrompt(description, quickPreferences)");
    expect(sfxPanelSource).toContain(
      "requestSfxRecipe(description, false, provider, undefined, quickPreferences)",
    );
    expect(sfxPanelSource).toContain("const preferencesSnapshot = quickPreferences;");
    expect(sfxPanelSource).toContain("maxLength={200}");
    expect(sfxPanelSource).toMatch(/type="text"[\s\S]{0,120}maxLength=\{200\}/);
  });

  it("renders optional per-layer lowpass controls and keeps the summary free of layer counts", () => {
    for (const key of ["sfxFieldLowpassHz", "sfxFieldLowpassEnable", "sfxFieldLowpassClear"]) {
      for (const language of LANGUAGES) {
        expect(translate(language, key as TranslationKey), `${language}:${key}`).not.toBe(key);
      }
    }
    expect(sfxPanelSource).toContain('"sfxFieldLowpassHz"');
    expect(sfxPanelSource).toContain('"sfxFieldLowpassEnable"');
    expect(sfxPanelSource).toContain('"sfxFieldLowpassClear"');
    expect(sfxPanelSource).toContain("enableSfxLayerLowpass(recipe, index)");
    expect(sfxPanelSource).toContain("clearSfxLayerLowpass(recipe, index)");
    expect(sfxPanelSource).not.toContain("result.recipe.layers.length");
    expect(sfxPanelSource).toContain('t("sfxRecipeSummary", {\n              duration: result.render.duration_ms,\n            })');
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
    expect(html).not.toContain("\n## Sound preferences\n");
    expect(html).not.toContain("These quick selections");
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("autofocus");
    expect(html).not.toContain("window.location");
  });

  it("orders generation, result/preview, recipe editing and prompt preview with Copy prompt inside the preview", () => {
    vi.stubGlobal("window", {});
    const t = (key: TranslationKey, params?: TranslationParams) =>
      translate("en", key, params);
    const html = renderToStaticMarkup(
      <LanguageProvider initialLanguage="en">
        <SfxPanel provider={provider} onOpenSettings={() => {}} active />
      </LanguageProvider>,
    );

    const descriptionInput = html.indexOf(`placeholder="${t("sfxDescriptionPlaceholder")}"`);
    const waveform = html.indexOf('class="sfx-waveform');
    const previewButton = html.indexOf(`>${t("sfxPreview")}</button>`);
    const recipeInput = html.indexOf(`placeholder="${t("sfxRecipePlaceholder")}"`);
    const validateButton = html.indexOf(`>${t("sfxValidateRender")}</button>`);
    const promptPreview = html.indexOf("<details class=\"ai-preview-details\"");
    const copyPrompt = html.indexOf(`>${t("sfxCopyPrompt")}</button>`);

    for (const index of [descriptionInput, waveform, previewButton, recipeInput, validateButton, promptPreview, copyPrompt]) {
      expect(index).toBeGreaterThanOrEqual(0);
    }
    expect(descriptionInput).toBeLessThan(waveform);
    expect(waveform).toBeLessThan(previewButton);
    expect(previewButton).toBeLessThan(recipeInput);
    expect(recipeInput).toBeLessThan(validateButton);
    expect(validateButton).toBeLessThan(promptPreview);
    expect(promptPreview).toBeLessThan(copyPrompt);
    expect(html.split(`>${t("sfxCopyPrompt")}</button>`)).toHaveLength(2);
  });

  it("highlights Preview and Generate as primary buttons while keeping preview actions secondary", () => {
    vi.stubGlobal("window", {});
    const browserHtml = renderToStaticMarkup(
      <LanguageProvider initialLanguage="en">
        <SfxPanel provider={provider} onOpenSettings={() => {}} active />
      </LanguageProvider>,
    );
    expect(browserHtml).toMatch(/class="ai-primary"[^>]*>Preview<\/button>/);
    expect(browserHtml).not.toMatch(/class="ai-primary"[^>]*>Stop preview<\/button>/);
    expect(browserHtml).not.toMatch(/class="ai-primary"[^>]*>Save WAV<\/button>/);

    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const readyProvider = {
      format: "openai" as const,
      baseUrl: "https://example.invalid/v1",
      model: "test-model",
      apiKey: "test-key",
    };
    const desktopHtml = renderToStaticMarkup(
      <LanguageProvider initialLanguage="en">
        <SfxPanel provider={readyProvider} onOpenSettings={() => {}} active />
      </LanguageProvider>,
    );
    expect(desktopHtml).toMatch(/class="ai-primary"[^>]*>Generate recipe<\/button>/);
    expect(desktopHtml).toMatch(/class="ai-primary"[^>]*>Preview<\/button>/);
    expect(desktopHtml).not.toMatch(/class="ai-primary"[^>]*>Validate and render<\/button>/);
    expect(desktopHtml.match(/ai-primary/g)).toHaveLength(2);
  });

  it("wires app feedback only into explicit Generate and Validate and Render actions", () => {
    function slice(source: string, start: string, end: string): string {
      const from = source.indexOf(start);
      const to = source.indexOf(end, from + start.length);
      expect(from).toBeGreaterThanOrEqual(0);
      expect(to).toBeGreaterThan(from);
      return source.slice(from, to);
    }

    const copyPromptBody = slice(sfxPanelSource, "async function copyPrompt", "async function validateAndRender");
    const validateBody = slice(sfxPanelSource, "async function validateAndRender", "async function generate");
    const generateBody = slice(sfxPanelSource, "async function generate", "async function preview");
    const previewAndExportBody = slice(sfxPanelSource, "async function preview", "function onErrorText");

    for (const body of [copyPromptBody, previewAndExportBody]) {
      expect(body).not.toMatch(/reportSfxOutcome|emitSuccess|emitFailure|uiChime|prepareChime|feedback/);
    }
    expect(validateBody).toContain("runSfxExplicitValidateAndRender");
    expect(validateBody).toContain("prepareChime: () => uiChime.prepare()");
    expect(generateBody).toContain("runSfxExplicitGenerate");
    expect(generateBody).toContain("prepareChime: () => uiChime.prepare()");
    expect(sfxPanelSource).toMatch(
      /onOutcome: \(attempt\) => \{[\s\S]*reportSfxOutcome\(feedbackRef\.current, "render", "auto"/,
    );
  });
});
