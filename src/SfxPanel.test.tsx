import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LanguageProvider, translate, type TranslationKey, type TranslationParams } from "./i18n";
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
});
