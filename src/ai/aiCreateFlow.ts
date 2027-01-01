import type { UiMessage } from "../i18n";
import { parseProject } from "../project";
import {
  emitFailure,
  emitSuccess,
  type AppFeedback,
  type ToastFailureCategory,
  type ToastSuccessKey,
} from "../uiFeedback";
import { parseAiProject } from "./parse";

export type AiValidationIssue = { code: string; path: string; message: string };
export type AiValidationReport = { errors: AiValidationIssue[]; warnings: unknown[] };
export type AiValidateJson = (json: string) => Promise<AiValidationReport>;
export type AiOnLoad = (json: string) => boolean | void;

export type AiLoadDeps = {
  desktop: boolean;
  /** Desktop validation; required when `desktop` is true. */
  validateJson?: AiValidateJson;
  onLoad: AiOnLoad;
  feedback?: AppFeedback;
  /** Called synchronously before parsing/validation, for Web Audio unlock. */
  prepareChime?: () => void;
};

export type AiLoadOutcome =
  | { ok: true; message: UiMessage }
  | { ok: false; error: UiMessage; category: ToastFailureCategory };

export type AiGenerateOutcome =
  | { outcome: "loaded"; text: string; message: UiMessage }
  | {
      outcome: "autoLoadFailed";
      text: string;
      error: UiMessage;
      category: ToastFailureCategory;
    }
  | { outcome: "providerFailed"; text: string; error: UiMessage };

export type AiGenerateDeps = {
  request: (onText: (text: string) => void) => Promise<string>;
  load: AiLoadDeps;
  onText?: (text: string) => void;
  /** Called synchronously before the provider request starts, for Web Audio unlock. */
  prepareChime?: () => void;
};

function failLoad(
  deps: AiLoadDeps,
  category: ToastFailureCategory,
  error: UiMessage,
): AiLoadOutcome {
  emitFailure(deps.feedback, category);
  return { ok: false, error, category };
}

function tryOnLoad(deps: AiLoadDeps, json: string): UiMessage | null {
  try {
    if (deps.onLoad(json) === false) return { key: "aiLoadFailed" };
    return null;
  } catch {
    // Never leak raw stacks or provider text into the error panel or toast.
    return { key: "aiLoadFailed" };
  }
}

async function loadAiProjectText(
  text: string,
  successToastKey: ToastSuccessKey,
  deps: AiLoadDeps,
): Promise<AiLoadOutcome> {
  const parsed = parseAiProject(text);
  if (!parsed.ok) {
    return failLoad(deps, "parse", { raw: parsed.error });
  }
  const json = JSON.stringify(parsed.value, null, 2);

  if (deps.desktop) {
    let report: AiValidationReport;
    try {
      if (!deps.validateJson) throw new Error("validateJson is unavailable.");
      report = await deps.validateJson(json);
    } catch (failure) {
      return failLoad(deps, "projectValidation", {
        key: "validationFailed",
        params: { error: failure instanceof Error ? failure.message : String(failure) },
      });
    }
    if (report.errors.length > 0) {
      return failLoad(deps, "projectValidation", {
        raw: report.errors
          .map((issue) => `${issue.code} ${issue.path || "/"} — ${issue.message}`)
          .join("\n"),
      });
    }
    const loadError = tryOnLoad(deps, json);
    if (loadError) return failLoad(deps, "load", loadError);
    emitSuccess(deps.feedback, successToastKey);
    return {
      ok: true,
      message:
        report.warnings.length > 0
          ? { key: "aiProjectLoadedWithWarnings", params: { warnings: report.warnings.length } }
          : { key: "statusAiProjectLoaded" },
    };
  }

  const view = parseProject(json);
  if (!view.project) {
    return failLoad(deps, "projectValidation", {
      key: "couldNotReadProject",
      params: { error: view.error ?? "" },
    });
  }
  if (view.project.schema_version !== "1.0" || view.project.ppq !== 480) {
    return failLoad(deps, "projectValidation", { key: "unsupportedProject" });
  }
  const loadError = tryOnLoad(deps, json);
  if (loadError) return failLoad(deps, "load", loadError);
  emitSuccess(deps.feedback, successToastKey);
  return { ok: true, message: { key: "aiProjectLoadedBrowser" } };
}

/** Manual load: unlocks audio in the click gesture before parsing/validation. */
export function startAiLoad(
  text: string,
  successToastKey: ToastSuccessKey,
  deps: AiLoadDeps,
): Promise<AiLoadOutcome> {
  try {
    deps.prepareChime?.();
  } catch {
    // Audio unlock must never block loading.
  }
  return loadAiProjectText(text, successToastKey, deps);
}

async function runAiCreateGeneration(deps: AiGenerateDeps): Promise<AiGenerateOutcome> {
  let accumulated = "";
  const trackText = (text: string) => {
    accumulated = text;
    try {
      deps.onText?.(text);
    } catch {
      // UI streaming callback must not disturb the provider request.
    }
  };

  let text: string;
  try {
    text = await deps.request(trackText);
  } catch (failure) {
    emitFailure(deps.load.feedback, "provider");
    return {
      outcome: "providerFailed",
      text: accumulated,
      error: { raw: failure instanceof Error ? failure.message : String(failure) },
    };
  }

  const loaded = await loadAiProjectText(text, "toastAiProjectGeneratedAndLoaded", deps.load);
  if (loaded.ok) {
    return { outcome: "loaded", text, message: loaded.message };
  }
  return {
    outcome: "autoLoadFailed",
    text,
    error: loaded.error,
    category: loaded.category,
  };
}

export function startAiCreateGeneration(deps: AiGenerateDeps): Promise<AiGenerateOutcome> {
  try {
    deps.prepareChime?.();
  } catch {
    // Audio unlock must never block generation.
  }
  return runAiCreateGeneration(deps);
}
