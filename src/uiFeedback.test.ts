import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { LANGUAGES, translate } from "./i18n";
import {
  TOAST_DURATION_MS,
  TOAST_FAILURE_CATEGORIES,
  TOAST_FAILURE_KEYS,
  createToastController,
  emitFailure,
  emitSuccess,
  failureToast,
  successToast,
  toastA11y,
  type AppToastState,
} from "./uiFeedback";

describe("ui feedback toast controller", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("uses a fixed 4000 ms duration and removes the toast at the boundary", () => {
    expect(TOAST_DURATION_MS).toBe(4000);
    let state: AppToastState | null = null;
    const controller = createToastController((next) => {
      state = next;
    });

    controller.show("success", "toastAiProjectLoaded");
    expect(state).toMatchObject({
      toast: { kind: "success", messageKey: "toastAiProjectLoaded" },
    });

    vi.advanceTimersByTime(3999);
    expect(state).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(state).toBeNull();
    controller.dispose();
  });

  it("replaces the current toast and restarts the full timer without the old timer closing it", () => {
    const onChange = vi.fn<(state: AppToastState | null) => void>();
    const controller = createToastController(onChange);

    controller.show("success", "toastAiProjectLoaded");
    vi.advanceTimersByTime(3000);
    controller.show("failure", "toastFailureLoad");
    expect(onChange).toHaveBeenCalledTimes(2);
    const replaced = onChange.mock.calls[1]![0]!;
    expect(replaced.toast).toEqual({ kind: "failure", messageKey: "toastFailureLoad" });
    expect(replaced.id).toBeGreaterThan(onChange.mock.calls[0]![0]!.id);

    vi.advanceTimersByTime(1000);
    expect(onChange).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(2999);
    expect(onChange).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    expect(onChange).toHaveBeenLastCalledWith(null);
    controller.dispose();
  });

  it("does not queue notifications when replaced repeatedly", () => {
    const onChange = vi.fn<(state: AppToastState | null) => void>();
    const controller = createToastController(onChange);
    controller.show("success", "toastSfxGenerated");
    controller.show("success", "toastSfxRendered");
    controller.show("failure", "toastFailureParse");
    expect(onChange).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(4000);
    expect(onChange).toHaveBeenCalledTimes(4);
    expect(onChange).toHaveBeenLastCalledWith(null);
    controller.dispose();
  });

  it("clears pending timers on dispose without notifying after unmount", () => {
    const onChange = vi.fn<(state: AppToastState | null) => void>();
    const controller = createToastController(onChange);
    controller.show("success", "toastAiProjectLoaded");
    controller.dispose();
    vi.advanceTimersByTime(8000);
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("does not persist notifications anywhere", () => {
    const setItem = vi.fn();
    const removeItem = vi.fn();
    vi.stubGlobal("localStorage", { setItem, removeItem });
    vi.stubGlobal("sessionStorage", { setItem, removeItem });
    const controller = createToastController(() => {});
    controller.show("success", "toastAiProjectLoaded");
    vi.advanceTimersByTime(4000);
    expect(setItem).not.toHaveBeenCalled();
    expect(removeItem).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("maps success and failure kinds to accessible live-region semantics", () => {
    expect(toastA11y("success")).toEqual({ role: "status", ariaLive: "polite" });
    expect(toastA11y("failure")).toEqual({ role: "alert", ariaLive: "assertive" });
  });
});

describe("ui feedback toast mapping and side effects", () => {
  it("maps every failure category to a distinct four-language translation key", () => {
    expect([...TOAST_FAILURE_CATEGORIES].sort()).toEqual(
      [
        "provider",
        "parse",
        "recipeValidation",
        "recipeRender",
        "projectValidation",
        "load",
        "input",
        "generic",
      ].sort(),
    );
    const keys = new Set<string>();
    for (const category of TOAST_FAILURE_CATEGORIES) {
      const toast = failureToast(category);
      expect(toast.kind).toBe("failure");
      expect(toast.messageKey).toBe(TOAST_FAILURE_KEYS[category]);
      keys.add(toast.messageKey);
      for (const language of LANGUAGES) {
        const text = translate(language, TOAST_FAILURE_KEYS[category]);
        expect(text, `${language}:${category}`).not.toBe(TOAST_FAILURE_KEYS[category]);
        expect(text, `${language}:${category}`).not.toBe("");
      }
    }
    expect(keys.size).toBe(TOAST_FAILURE_CATEGORIES.length);
  });

  it("builds success toasts with the requested success key", () => {
    expect(successToast("toastAiProjectGeneratedAndLoaded")).toEqual({
      kind: "success",
      messageKey: "toastAiProjectGeneratedAndLoaded",
    });
    expect(successToast("toastAiProjectLoaded")).toEqual({
      kind: "success",
      messageKey: "toastAiProjectLoaded",
    });
    expect(successToast("toastSfxGenerated").kind).toBe("success");
    expect(successToast("toastSfxRendered").kind).toBe("success");
  });

  it("emits toast and chime and swallows feedback callback failures", () => {
    const onToast = vi.fn();
    const onChime = vi.fn();
    emitSuccess({ onToast, onChime }, "toastAiProjectLoaded");
    expect(onToast).toHaveBeenCalledWith({
      kind: "success",
      messageKey: "toastAiProjectLoaded",
    });
    expect(onChime).toHaveBeenCalledWith("success");

    emitFailure({ onToast, onChime }, "projectValidation");
    expect(onToast).toHaveBeenLastCalledWith({
      kind: "failure",
      messageKey: "toastFailureProjectValidation",
    });
    expect(onChime).toHaveBeenLastCalledWith("failure");

    const chime = vi.fn();
    expect(() =>
      emitFailure(
        {
          onToast: () => {
            throw new Error("toast layer failed");
          },
          onChime: chime,
        },
        "generic",
      ),
    ).not.toThrow();
    expect(chime).toHaveBeenCalledWith("failure");
  });
});
