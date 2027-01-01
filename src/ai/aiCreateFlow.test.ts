import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import { LanguageProvider } from "../i18n";
import type { AppToast, AppToastKind } from "../uiFeedback";
import { AiCreatePanel } from "./AiCreatePanel";
import {
  startAiCreateGeneration,
  startAiLoad,
  type AiLoadDeps,
  type AiValidationReport,
} from "./aiCreateFlow";

const demoText = JSON.stringify(demo, null, 2);

function feedbackSpy() {
  const onToast = vi.fn<(toast: AppToast) => void>();
  const onChime = vi.fn<(kind: AppToastKind) => void>();
  return { feedback: { onToast, onChime }, onToast, onChime };
}

function makeValidate(overrides: Partial<AiValidationReport> = {}) {
  return vi.fn(
    async (): Promise<AiValidationReport> => ({
      errors: overrides.errors ?? [],
      warnings: overrides.warnings ?? [],
    }),
  );
}

function desktopLoadDeps(overrides: Partial<AiLoadDeps> = {}): AiLoadDeps {
  return {
    desktop: true,
    validateJson: makeValidate(),
    onLoad: vi.fn(() => true),
    ...overrides,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AI Create generation flow", () => {
  it("streams only text until the final response, then auto-loads once and reports success once", async () => {
    const { feedback, onToast, onChime } = feedbackSpy();
    const validateJson = makeValidate();
    const onLoad = vi.fn(() => true);
    const onText = vi.fn();
    let resolveRequest: (text: string) => void = () => {};
    const request = vi.fn((stream: (text: string) => void) => {
      stream('{"partial":');
      stream('{"partial": true}');
      return new Promise<string>((resolve) => {
        resolveRequest = resolve;
      });
    });

    const pending = startAiCreateGeneration({
      request,
      onText,
      load: { desktop: true, validateJson, onLoad, feedback },
    });

    expect(onText).toHaveBeenLastCalledWith('{"partial": true}');
    expect(validateJson).not.toHaveBeenCalled();
    expect(onLoad).not.toHaveBeenCalled();
    expect(onToast).not.toHaveBeenCalled();
    expect(onChime).not.toHaveBeenCalled();

    resolveRequest(demoText);
    const outcome = await pending;

    expect(outcome.outcome).toBe("loaded");
    expect(validateJson).toHaveBeenCalledTimes(1);
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(onToast).toHaveBeenCalledTimes(1);
    expect(onToast).toHaveBeenCalledWith({
      kind: "success",
      messageKey: "toastAiProjectGeneratedAndLoaded",
    });
    expect(onChime).toHaveBeenCalledTimes(1);
    expect(onChime).toHaveBeenCalledWith("success");
    if (outcome.outcome === "loaded") {
      expect(outcome.text).toBe(demoText);
      expect(outcome.message).toEqual({ key: "statusAiProjectLoaded" });
    }
  });

  it("treats warnings as a successful auto-load", async () => {
    const { feedback, onToast } = feedbackSpy();
    const outcome = await startAiCreateGeneration({
      request: async () => demoText,
      load: desktopLoadDeps({
        validateJson: makeValidate({ warnings: [{ code: "W", path: "/", message: "w" }] }),
        feedback,
      }),
    });
    expect(outcome.outcome).toBe("loaded");
    if (outcome.outcome === "loaded") {
      expect(outcome.message).toEqual({
        key: "aiProjectLoadedWithWarnings",
        params: { warnings: 1 },
      });
    }
    expect(onToast).toHaveBeenCalledWith({
      kind: "success",
      messageKey: "toastAiProjectGeneratedAndLoaded",
    });
  });

  it("reports a parse failure without calling validation, onLoad or success", async () => {
    const { feedback, onToast, onChime } = feedbackSpy();
    const validateJson = makeValidate();
    const onLoad = vi.fn(() => true);
    const outcome = await startAiCreateGeneration({
      request: async () => "not a json object",
      load: { desktop: true, validateJson, onLoad, feedback },
    });

    expect(outcome.outcome).toBe("autoLoadFailed");
    if (outcome.outcome === "autoLoadFailed") {
      expect(outcome.text).toBe("not a json object");
      expect(outcome.category).toBe("parse");
      expect(outcome.error).toHaveProperty("raw");
    }
    expect(validateJson).not.toHaveBeenCalled();
    expect(onLoad).not.toHaveBeenCalled();
    expect(onToast).toHaveBeenCalledTimes(1);
    expect(onToast).toHaveBeenCalledWith({ kind: "failure", messageKey: "toastFailureParse" });
    expect(onChime).toHaveBeenCalledTimes(1);
    expect(onChime).toHaveBeenCalledWith("failure");
  });

  it("reports desktop validation errors as projectValidation and never success", async () => {
    const { feedback, onToast } = feedbackSpy();
    const onLoad = vi.fn(() => true);
    const outcome = await startAiCreateGeneration({
      request: async () => demoText,
      load: {
        desktop: true,
        validateJson: makeValidate({
          errors: [{ code: "E_PROJECT", path: "/tracks/0", message: "bad track" }],
        }),
        onLoad,
        feedback,
      },
    });

    expect(outcome.outcome).toBe("autoLoadFailed");
    if (outcome.outcome === "autoLoadFailed") {
      expect(outcome.category).toBe("projectValidation");
      expect(JSON.stringify(outcome.error)).toContain("E_PROJECT /tracks/0");
    }
    expect(onLoad).not.toHaveBeenCalled();
    expect(onToast).toHaveBeenCalledTimes(1);
    expect(onToast).toHaveBeenCalledWith({
      kind: "failure",
      messageKey: "toastFailureProjectValidation",
    });
  });

  it("maps validateJson failures to projectValidation", async () => {
    const { feedback, onToast } = feedbackSpy();
    const outcome = await startAiCreateGeneration({
      request: async () => demoText,
      load: {
        desktop: true,
        validateJson: vi.fn(async () => {
          throw new Error("ipc down");
        }),
        onLoad: vi.fn(() => true),
        feedback,
      },
    });
    expect(outcome.outcome).toBe("autoLoadFailed");
    if (outcome.outcome === "autoLoadFailed") {
      expect(outcome.category).toBe("projectValidation");
      expect(outcome.error).toEqual({
        key: "validationFailed",
        params: { error: "ipc down" },
      });
    }
    expect(onToast).toHaveBeenCalledWith({
      kind: "failure",
      messageKey: "toastFailureProjectValidation",
    });
  });

  it.each([
    ["returns false", vi.fn(() => false)],
    [
      "throws",
      vi.fn(() => {
        throw new Error("raw stack secret");
      }),
    ],
  ])("reports onLoad %s as a load failure without leaking raw errors", async (_name, onLoad) => {
    const { feedback, onToast, onChime } = feedbackSpy();
    const outcome = await startAiCreateGeneration({
      request: async () => demoText,
      load: desktopLoadDeps({ onLoad, feedback }),
    });

    expect(outcome.outcome).toBe("autoLoadFailed");
    if (outcome.outcome === "autoLoadFailed") {
      expect(outcome.category).toBe("load");
      expect(outcome.error).toEqual({ key: "aiLoadFailed" });
    }
    expect(JSON.stringify(outcome)).not.toContain("raw stack secret");
    expect(onToast).toHaveBeenCalledTimes(1);
    expect(onToast).toHaveBeenCalledWith({ kind: "failure", messageKey: "toastFailureLoad" });
    expect(onChime).toHaveBeenCalledWith("failure");
  });

  it("reports provider failure with the partial text and no auto-load attempt", async () => {
    const { feedback, onToast, onChime } = feedbackSpy();
    const validateJson = makeValidate();
    const onLoad = vi.fn(() => true);
    const onText = vi.fn();
    const request = vi.fn((stream: (text: string) => void) => {
      stream("partial provider text");
      return Promise.reject(new Error("Provider returned HTTP 401: secret-key"));
    });

    const outcome = await startAiCreateGeneration({
      request,
      onText,
      load: { desktop: true, validateJson, onLoad, feedback },
    });

    expect(outcome.outcome).toBe("providerFailed");
    if (outcome.outcome === "providerFailed") {
      expect(outcome.text).toBe("partial provider text");
      expect(outcome.error).toEqual({
        raw: "Provider returned HTTP 401: secret-key",
      });
    }
    expect(onText).toHaveBeenCalledWith("partial provider text");
    expect(validateJson).not.toHaveBeenCalled();
    expect(onLoad).not.toHaveBeenCalled();
    expect(onToast).toHaveBeenCalledTimes(1);
    expect(onToast).toHaveBeenCalledWith({
      kind: "failure",
      messageKey: "toastFailureProvider",
    });
    expect(JSON.stringify(onToast.mock.calls[0]![0])).not.toContain("secret-key");
    expect(onChime).toHaveBeenCalledTimes(1);
    expect(onChime).toHaveBeenCalledWith("failure");
    expect(feedback.onChime).toHaveBeenCalledWith("failure");
  });

  it("keeps empty text when the provider fails before streaming", async () => {
    const { feedback } = feedbackSpy();
    const outcome = await startAiCreateGeneration({
      request: async () => {
        throw new Error("network down");
      },
      load: desktopLoadDeps({ feedback }),
    });
    expect(outcome.outcome).toBe("providerFailed");
    if (outcome.outcome === "providerFailed") expect(outcome.text).toBe("");
  });

  it("calls prepare synchronously before the provider request even when prepare throws", async () => {
    const { feedback } = feedbackSpy();
    const order: string[] = [];
    const request = vi.fn(async () => {
      order.push("request");
      return demoText;
    });
    const pending = startAiCreateGeneration({
      request,
      prepareChime: () => {
        order.push("prepare");
      },
      load: desktopLoadDeps({ feedback }),
    });
    expect(order).toEqual(["prepare", "request"]);
    await pending;

    const orderWithThrow: string[] = [];
    const outcome = await startAiCreateGeneration({
      request: async () => {
        orderWithThrow.push("request");
        return demoText;
      },
      prepareChime: () => {
        orderWithThrow.push("prepare");
        throw new Error("audio unavailable");
      },
      load: desktopLoadDeps({ feedback }),
    });
    expect(orderWithThrow).toEqual(["prepare", "request"]);
    expect(outcome.outcome).toBe("loaded");
  });

  it("does not let feedback callback failures block the result", async () => {
    const onChime = vi.fn();
    const feedback = {
      onToast: () => {
        throw new Error("toast failed");
      },
      onChime,
    };
    const outcome = await startAiCreateGeneration({
      request: async () => demoText,
      load: desktopLoadDeps({ feedback }),
    });
    expect(outcome.outcome).toBe("loaded");
    expect(onChime).toHaveBeenCalledWith("success");
  });
});

describe("AI Create manual load flow", () => {
  it("loads desktop text manually, updates with warnings and reports the manual toast", async () => {
    const { feedback, onToast, onChime } = feedbackSpy();
    const validateJson = makeValidate();
    const onLoad = vi.fn((_json: string) => true);
    const outcome = await startAiLoad(demoText, "toastAiProjectLoaded", {
      desktop: true,
      validateJson,
      onLoad,
      feedback,
    });

    expect(outcome).toEqual({ ok: true, message: { key: "statusAiProjectLoaded" } });
    expect(validateJson).toHaveBeenCalledTimes(1);
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(onLoad.mock.calls[0]![0]))).toEqual(demo);
    expect(onToast).toHaveBeenCalledTimes(1);
    expect(onToast).toHaveBeenCalledWith({ kind: "success", messageKey: "toastAiProjectLoaded" });
    expect(onChime).toHaveBeenCalledWith("success");

    const warningOutcome = await startAiLoad(demoText, "toastAiProjectLoaded", {
      desktop: true,
      validateJson: makeValidate({ warnings: [{}, {}] }),
      onLoad: vi.fn(() => true),
      feedback,
    });
    expect(warningOutcome).toEqual({
      ok: true,
      message: { key: "aiProjectLoadedWithWarnings", params: { warnings: 2 } },
    });
  });

  it("reports manual desktop parse, validation, load false and load throw failures", async () => {
    const { feedback, onToast, onChime } = feedbackSpy();
    const parseOutcome = await startAiLoad("no object", "toastAiProjectLoaded", {
      desktop: true,
      validateJson: makeValidate(),
      onLoad: vi.fn(() => true),
      feedback,
    });
    expect(parseOutcome).toMatchObject({ ok: false, category: "parse" });

    const validationOutcome = await startAiLoad(demoText, "toastAiProjectLoaded", {
      desktop: true,
      validateJson: makeValidate({
        errors: [{ code: "E_BAD", path: "/", message: "bad" }],
      }),
      onLoad: vi.fn(() => true),
      feedback,
    });
    expect(validationOutcome).toMatchObject({ ok: false, category: "projectValidation" });

    const loadFalse = await startAiLoad(demoText, "toastAiProjectLoaded", {
      desktop: true,
      validateJson: makeValidate(),
      onLoad: vi.fn(() => false),
      feedback,
    });
    expect(loadFalse).toMatchObject({
      ok: false,
      category: "load",
      error: { key: "aiLoadFailed" },
    });

    const loadThrow = await startAiLoad(demoText, "toastAiProjectLoaded", {
      desktop: true,
      validateJson: makeValidate(),
      onLoad: vi.fn(() => {
        throw new Error("boom");
      }),
      feedback,
    });
    expect(loadThrow).toMatchObject({
      ok: false,
      category: "load",
      error: { key: "aiLoadFailed" },
    });

    expect(onToast.mock.calls.map((call) => call[0].messageKey)).toEqual([
      "toastFailureParse",
      "toastFailureProjectValidation",
      "toastFailureLoad",
      "toastFailureLoad",
    ]);
    expect(onToast.mock.calls.every((call) => call[0]?.kind === "failure")).toBe(true);
    expect(onChime).toHaveBeenCalledTimes(4);
    expect(onChime).toHaveBeenCalledWith("failure");
  });

  it("loads browser text through parseProject without desktop validation", async () => {
    const { feedback, onToast, onChime } = feedbackSpy();
    const validateJson = makeValidate();
    const onLoad = vi.fn((_json: string) => true);
    const outcome = await startAiLoad(demoText, "toastAiProjectLoaded", {
      desktop: false,
      validateJson,
      onLoad,
      feedback,
    });

    expect(outcome).toEqual({ ok: true, message: { key: "aiProjectLoadedBrowser" } });
    expect(validateJson).not.toHaveBeenCalled();
    expect(onLoad).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(onLoad.mock.calls[0]![0]))).toEqual(demo);
    expect(onToast).toHaveBeenCalledWith({ kind: "success", messageKey: "toastAiProjectLoaded" });
    expect(onChime).toHaveBeenCalledWith("success");
  });

  it("reports browser parse, unsupported project and onLoad failures", async () => {
    const { feedback, onToast, onChime } = feedbackSpy();
    const parseOutcome = await startAiLoad("no object", "toastAiProjectLoaded", {
      desktop: false,
      onLoad: vi.fn(() => true),
      feedback,
    });
    expect(parseOutcome).toMatchObject({ ok: false, category: "parse" });

    const unsupportedOutcome = await startAiLoad(
      JSON.stringify({ ...demo, schema_version: "2.0" }),
      "toastAiProjectLoaded",
      {
        desktop: false,
        onLoad: vi.fn(() => true),
        feedback,
      },
    );
    expect(unsupportedOutcome).toMatchObject({
      ok: false,
      category: "projectValidation",
      error: { key: "unsupportedProject" },
    });

    const loadOutcome = await startAiLoad(demoText, "toastAiProjectLoaded", {
      desktop: false,
      onLoad: vi.fn(() => false),
      feedback,
    });
    expect(loadOutcome).toMatchObject({
      ok: false,
      category: "load",
      error: { key: "aiLoadFailed" },
    });

    expect(onToast.mock.calls.map((call) => call[0].messageKey)).toEqual([
      "toastFailureParse",
      "toastFailureProjectValidation",
      "toastFailureLoad",
    ]);
    expect(onChime).toHaveBeenCalledTimes(3);
    expect(onChime).toHaveBeenCalledWith("failure");
  });

  it("unlocks audio before manual desktop validation", async () => {
    const { feedback } = feedbackSpy();
    const order: string[] = [];
    const validateJson = vi.fn(async (): Promise<AiValidationReport> => {
      order.push("validate");
      return { errors: [], warnings: [] };
    });
    const outcome = await startAiLoad(demoText, "toastAiProjectLoaded", {
      desktop: true,
      validateJson,
      onLoad: () => {
        order.push("load");
        return true;
      },
      feedback,
      prepareChime: () => order.push("prepare"),
    });
    expect(outcome.ok).toBe(true);
    expect(order).toEqual(["prepare", "validate", "load"]);
  });
});

describe("AI Create generate button", () => {
  it("uses the primary button style in desktop mode and is absent in browser mode", () => {
    vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
    const desktopPanel = createElement(AiCreatePanel, {
      provider: {
        format: "openai" as const,
        baseUrl: "https://api.openai.com/v1",
        model: "test-model",
        apiKey: "test-key",
      },
      onOpenSettings: () => {},
      onLoad: () => true,
    });
    const html = renderToStaticMarkup(
      createElement(LanguageProvider, { initialLanguage: "en", children: desktopPanel }),
    );
    expect(html).toMatch(/<button[^>]*class="ai-primary"[^>]*>Generate<\/button>/);
    expect(html).toContain('data-primary="true"');
    expect(html.match(/ai-primary/g)).toHaveLength(1);
    expect(html).toContain('role="status"');
    expect(html).not.toContain("Generation finished. Review or edit the result");

    vi.stubGlobal("window", {});
    const browserPanel = createElement(AiCreatePanel, {
      provider: { format: "openai" as const, baseUrl: "", model: "", apiKey: "" },
      onOpenSettings: () => {},
      onLoad: () => true,
    });
    const browserHtml = renderToStaticMarkup(
      createElement(LanguageProvider, { initialLanguage: "en", children: browserPanel }),
    );
    expect(browserHtml).not.toContain(">Generate<");
  });
});
