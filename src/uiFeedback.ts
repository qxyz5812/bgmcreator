import type { TranslationKey } from "./i18n";

export type AppToastKind = "success" | "failure";

export type ToastSuccessKey =
  | "toastAiProjectGeneratedAndLoaded"
  | "toastAiProjectLoaded"
  | "toastSfxGenerated"
  | "toastSfxRendered";

export type ToastFailureCategory =
  | "provider"
  | "parse"
  | "recipeValidation"
  | "recipeRender"
  | "projectValidation"
  | "load"
  | "input"
  | "generic";

export const TOAST_FAILURE_CATEGORIES: readonly ToastFailureCategory[] = [
  "provider",
  "parse",
  "recipeValidation",
  "recipeRender",
  "projectValidation",
  "load",
  "input",
  "generic",
];

export const TOAST_FAILURE_KEYS = {
  provider: "toastFailureProvider",
  parse: "toastFailureParse",
  recipeValidation: "toastFailureRecipeValidation",
  recipeRender: "toastFailureRecipeRender",
  projectValidation: "toastFailureProjectValidation",
  load: "toastFailureLoad",
  input: "toastFailureInput",
  generic: "toastFailureGeneric",
} as const satisfies Record<ToastFailureCategory, TranslationKey>;

export type ToastFailureMessageKey = (typeof TOAST_FAILURE_KEYS)[ToastFailureCategory];
export type ToastMessageKey = ToastSuccessKey | ToastFailureMessageKey;

export type AppToast = {
  kind: AppToastKind;
  messageKey: ToastMessageKey;
};

export const TOAST_DURATION_MS = 4000;

export type AppToastState = {
  toast: AppToast;
  /** Changes on every notification so the live region remounts and re-announces. */
  id: number;
};

export type ToastController = {
  show(kind: AppToastKind, messageKey: ToastMessageKey): void;
  dispose(): void;
};

export function createToastController(
  onChange: (state: AppToastState | null) => void,
  durationMs = TOAST_DURATION_MS,
): ToastController {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let nextId = 1;

  function clearTimer() {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  return {
    show(kind, messageKey) {
      clearTimer();
      const id = nextId;
      nextId += 1;
      onChange({ toast: { kind, messageKey }, id });
      timer = setTimeout(() => {
        timer = null;
        onChange(null);
      }, durationMs);
    },
    dispose() {
      clearTimer();
    },
  };
}

export function toastA11y(kind: AppToastKind): {
  role: "status" | "alert";
  ariaLive: "polite" | "assertive";
} {
  return kind === "failure"
    ? { role: "alert", ariaLive: "assertive" }
    : { role: "status", ariaLive: "polite" };
}

export function successToast(messageKey: ToastSuccessKey): AppToast {
  return { kind: "success", messageKey };
}

export function failureToast(category: ToastFailureCategory): AppToast {
  return { kind: "failure", messageKey: TOAST_FAILURE_KEYS[category] };
}

export type AppFeedback = {
  onToast?: (toast: AppToast) => void;
  onChime?: (kind: AppToastKind) => void;
};

function safeInvoke<T>(callback: ((arg: T) => void) | undefined, arg: T): void {
  if (!callback) return;
  try {
    callback(arg);
  } catch {
    // Feedback is a side channel; it must never block or roll back the action.
  }
}

export function emitFeedback(
  feedback: AppFeedback | undefined,
  kind: AppToastKind,
  messageKey: ToastMessageKey,
): void {
  safeInvoke(feedback?.onToast, { kind, messageKey });
  safeInvoke(feedback?.onChime, kind);
}

export function emitSuccess(
  feedback: AppFeedback | undefined,
  messageKey: ToastSuccessKey,
): void {
  emitFeedback(feedback, "success", messageKey);
}

export function emitFailure(
  feedback: AppFeedback | undefined,
  category: ToastFailureCategory,
): void {
  emitFeedback(feedback, "failure", TOAST_FAILURE_KEYS[category]);
}
