import type { SfxIssue } from "./audio/sfx";
import type { SfxInputSnapshot, SfxRenderAttempt, SfxRequestResult } from "./sfxUi";
import {
  emitFailure,
  emitSuccess,
  type AppFeedback,
  type ToastFailureCategory,
  type ToastSuccessKey,
} from "./uiFeedback";

export type SfxFeedbackAction = "generate" | "render";
export type SfxFeedbackOrigin = "explicit" | "auto" | "local";

export type SfxOutcome =
  | { status: "success" }
  | { status: "invalid"; issues: SfxIssue[] }
  | { status: "failed"; error: unknown };

function errorCode(error: unknown): string | null {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = error.code;
    if (typeof code === "string") return code;
  }
  return null;
}

export function sfxFailureCategoryFromCode(code: string | null): ToastFailureCategory {
  switch (code) {
    case "E_SFX_INPUT":
      return "input";
    case "E_SFX_PROVIDER_FAILED":
      return "provider";
    case "E_SFX_PARSE":
      return "parse";
    case "E_SFX_VERSION":
    case "E_SFX_SHAPE":
    case "E_SFX_RANGE":
    case "E_SFX_INVARIANT":
      return "recipeValidation";
    case "E_SFX_RENDER_FAILED":
    case "E_SFX_RENDER_UNAVAILABLE":
      return "recipeRender";
    default:
      return "generic";
  }
}

export function sfxOutcomeFailureCategory(
  outcome: Exclude<SfxOutcome, { status: "success" }>,
): ToastFailureCategory {
  if (outcome.status === "failed") return sfxFailureCategoryFromCode(errorCode(outcome.error));
  const categories = outcome.issues.map((issue) => sfxFailureCategoryFromCode(issue.code));
  if (categories.includes("parse")) return "parse";
  if (categories.includes("recipeValidation")) return "recipeValidation";
  if (categories.includes("recipeRender")) return "recipeRender";
  if (categories.includes("input")) return "input";
  if (categories.includes("provider")) return "provider";
  return "generic";
}

export function sfxAttemptOutcome(attempt: SfxRenderAttempt): SfxOutcome {
  if (attempt.status === "rendered") return { status: "success" };
  if (attempt.status === "invalid") return { status: "invalid", issues: attempt.issues };
  return { status: "failed", error: attempt.error };
}

export function prepareSfxChime(prepareChime?: () => void): void {
  try {
    prepareChime?.();
  } catch {
    // Audio unlock must never block the explicit action.
  }
}

export function reportSfxOutcome(
  feedback: AppFeedback | undefined,
  action: SfxFeedbackAction,
  origin: SfxFeedbackOrigin,
  outcome: SfxOutcome,
): void {
  if (origin !== "explicit") return;
  if (outcome.status === "success") {
    const key: ToastSuccessKey = action === "generate" ? "toastSfxGenerated" : "toastSfxRendered";
    emitSuccess(feedback, key);
    return;
  }
  emitFailure(feedback, sfxOutcomeFailureCategory(outcome));
}

export type SfxExplicitDeps = {
  feedback?: AppFeedback;
  /** Called synchronously inside the click gesture, before any async work. */
  prepareChime?: () => void;
};

export type SfxGenerateFlowDeps = SfxExplicitDeps & {
  request: () => Promise<SfxRequestResult>;
  render: (snapshot: SfxInputSnapshot) => Promise<SfxRenderAttempt>;
  isTokenCurrent: () => boolean;
  isSnapshotCurrent: (snapshot: SfxInputSnapshot) => boolean;
  /** Applies the provider response text to the editor and returns its snapshot. */
  onResponse: (response: string) => SfxInputSnapshot;
};

export type SfxGenerateFlowResult =
  | { status: "discarded" }
  | { status: "generated"; snapshot: SfxInputSnapshot; attempt: SfxRenderAttempt }
  | { status: "requestFailed"; error: unknown };

export async function runSfxExplicitGenerate(
  deps: SfxGenerateFlowDeps,
): Promise<SfxGenerateFlowResult> {
  prepareSfxChime(deps.prepareChime);
  let generated: SfxRequestResult;
  try {
    generated = await deps.request();
  } catch (error) {
    if (!deps.isTokenCurrent()) return { status: "discarded" };
    reportSfxOutcome(deps.feedback, "generate", "explicit", { status: "failed", error });
    return { status: "requestFailed", error };
  }
  if (!deps.isTokenCurrent() || generated.mode !== "generated") return { status: "discarded" };
  const snapshot = deps.onResponse(generated.response);
  const attempt = await deps.render(snapshot);
  if (!deps.isTokenCurrent() || !deps.isSnapshotCurrent(snapshot)) return { status: "discarded" };
  reportSfxOutcome(deps.feedback, "generate", "explicit", sfxAttemptOutcome(attempt));
  return { status: "generated", snapshot, attempt };
}

export type SfxValidateFlowDeps = SfxExplicitDeps & {
  snapshot: SfxInputSnapshot;
  render: (snapshot: SfxInputSnapshot) => Promise<SfxRenderAttempt>;
  isTokenCurrent: () => boolean;
  isSnapshotCurrent: (snapshot: SfxInputSnapshot) => boolean;
};

export async function runSfxExplicitValidateAndRender(
  deps: SfxValidateFlowDeps,
): Promise<SfxRenderAttempt | null> {
  prepareSfxChime(deps.prepareChime);
  const attempt = await deps.render(deps.snapshot);
  if (!deps.isTokenCurrent() || !deps.isSnapshotCurrent(deps.snapshot)) return null;
  reportSfxOutcome(deps.feedback, "render", "explicit", sfxAttemptOutcome(attempt));
  return attempt;
}
