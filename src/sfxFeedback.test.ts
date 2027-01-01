import { describe, expect, it, vi } from "vitest";

import { SfxError, type SfxIssue, type SfxRecipe, type SfxRender } from "./audio/sfx";
import {
  prepareSfxChime,
  reportSfxOutcome,
  runSfxExplicitGenerate,
  runSfxExplicitValidateAndRender,
  sfxAttemptOutcome,
  sfxFailureCategoryFromCode,
  sfxOutcomeFailureCategory,
  type SfxFeedbackOrigin,
  type SfxOutcome,
} from "./sfxFeedback";
import {
  SfxUiError,
  sfxInputSnapshot,
  type SfxInputSnapshot,
  type SfxRenderAttempt,
} from "./sfxUi";
import type { AppToast, AppToastKind } from "./uiFeedback";

function feedbackSpy() {
  const onToast = vi.fn<(toast: AppToast) => void>();
  const onChime = vi.fn<(kind: AppToastKind) => void>();
  return { feedback: { onToast, onChime }, onToast, onChime };
}

const recipe: SfxRecipe = {
  recipe_version: "1.1",
  seed: 1,
  layers: [
    { kind: "noise", start_ms: 0, duration_ms: 20, gain: 0.1, attack_ms: 0, release_ms: 0 },
  ],
};

const snapshot: SfxInputSnapshot = sfxInputSnapshot("menu click", JSON.stringify(recipe));

function renderFixture(): SfxRender {
  return {
    buffer: {} as AudioBuffer,
    sample_rate: 44100,
    channels: 2,
    frames: 882,
    duration_ms: 20,
  };
}

function rendered(snap: SfxInputSnapshot = snapshot): SfxRenderAttempt {
  return {
    status: "rendered",
    result: { recipe, render: renderFixture(), snapshot: snap },
  };
}

function invalid(code: string): SfxRenderAttempt {
  const issues: SfxIssue[] = [{ code, path: "/layers/0/duration_ms", message: "bad" }];
  return { status: "invalid", snapshot, issues };
}

type FailureOutcome = Exclude<SfxOutcome, { status: "success" }>;

function invalidOutcome(codes: string[]): FailureOutcome {
  return { status: "invalid", issues: codes.map((code) => ({ code, path: "", message: "bad" })) };
}

describe("SFX feedback mapping", () => {
  it("maps every stable error code to the ui-feedback failure category", () => {
    const cases: Array<[string | null, string]> = [
      ["E_SFX_INPUT", "input"],
      ["E_SFX_PROVIDER_FAILED", "provider"],
      ["E_SFX_PARSE", "parse"],
      ["E_SFX_VERSION", "recipeValidation"],
      ["E_SFX_SHAPE", "recipeValidation"],
      ["E_SFX_RANGE", "recipeValidation"],
      ["E_SFX_INVARIANT", "recipeValidation"],
      ["E_SFX_RENDER_FAILED", "recipeRender"],
      ["E_SFX_RENDER_UNAVAILABLE", "recipeRender"],
      ["E_SFX_UNKNOWN", "generic"],
      ["", "generic"],
      [null, "generic"],
    ];
    for (const [code, category] of cases) {
      expect(sfxFailureCategoryFromCode(code), String(code)).toBe(category);
    }
  });

  it("maps invalid attempts from their issues and falls back to generic", () => {
    expect(sfxOutcomeFailureCategory(invalidOutcome(["E_SFX_PARSE"]))).toBe("parse");
    expect(sfxOutcomeFailureCategory(invalidOutcome(["E_SFX_SHAPE"]))).toBe("recipeValidation");
    expect(sfxOutcomeFailureCategory(invalidOutcome(["E_SFX_VERSION", "E_SFX_INVARIANT"]))).toBe(
      "recipeValidation",
    );
    expect(sfxOutcomeFailureCategory(invalidOutcome([]))).toBe("generic");
  });

  it("reports each failure category once as a failure toast plus failure chime without raw text", () => {
    const failures: Array<[unknown, string]> = [
      [new SfxUiError("E_SFX_INPUT"), "toastFailureInput"],
      [new SfxUiError("E_SFX_PROVIDER_FAILED"), "toastFailureProvider"],
      [{ code: "E_SFX_PARSE" }, "toastFailureParse"],
      [{ code: "E_SFX_VERSION" }, "toastFailureRecipeValidation"],
      [{ code: "E_SFX_SHAPE" }, "toastFailureRecipeValidation"],
      [{ code: "E_SFX_RANGE" }, "toastFailureRecipeValidation"],
      [{ code: "E_SFX_INVARIANT" }, "toastFailureRecipeValidation"],
      [new SfxError("E_SFX_RENDER_FAILED", "raw internal detail"), "toastFailureRecipeRender"],
      [
        new SfxError("E_SFX_RENDER_UNAVAILABLE", "raw internal detail"),
        "toastFailureRecipeRender",
      ],
      [new Error("raw provider body secret-key"), "toastFailureGeneric"],
      [null, "toastFailureGeneric"],
    ];
    for (const [error, messageKey] of failures) {
      const { feedback, onToast, onChime } = feedbackSpy();
      reportSfxOutcome(feedback, "generate", "explicit", { status: "failed", error });
      expect(onToast).toHaveBeenCalledTimes(1);
      expect(onToast).toHaveBeenCalledWith({ kind: "failure", messageKey });
      expect(onChime).toHaveBeenCalledTimes(1);
      expect(onChime).toHaveBeenCalledWith("failure");
      expect(JSON.stringify(onToast.mock.calls[0]![0])).not.toContain("raw");
      expect(JSON.stringify(onToast.mock.calls[0]![0])).not.toContain("secret-key");
    }
  });

  it("keeps automatic and local outcomes silent", () => {
    const { feedback, onToast, onChime } = feedbackSpy();
    for (const origin of ["auto", "local"] as readonly SfxFeedbackOrigin[]) {
      reportSfxOutcome(feedback, "generate", origin, { status: "success" });
      reportSfxOutcome(feedback, "render", origin, {
        status: "failed",
        error: new SfxError("E_SFX_RENDER_FAILED", "raw"),
      });
      reportSfxOutcome(feedback, "render", origin, {
        status: "invalid",
        issues: [{ code: "E_SFX_PARSE", path: "", message: "bad" }],
      });
    }
    expect(onToast).not.toHaveBeenCalled();
    expect(onChime).not.toHaveBeenCalled();
  });
});

describe("SFX explicit Generate flow", () => {
  it("prepares the chime synchronously before the provider request and reports success once", async () => {
    const { feedback, onToast, onChime } = feedbackSpy();
    const order: string[] = [];
    const pending = runSfxExplicitGenerate({
      feedback,
      prepareChime: () => order.push("prepare"),
      request: async () => {
        order.push("request");
        return { mode: "generated", response: JSON.stringify(recipe) };
      },
      render: async () => {
        order.push("render");
        return rendered();
      },
      isTokenCurrent: () => true,
      isSnapshotCurrent: () => true,
      onResponse: () => {
        order.push("response");
        return snapshot;
      },
    });
    expect(order).toEqual(["prepare", "request"]);
    const result = await pending;
    expect(order).toEqual(["prepare", "request", "response", "render"]);
    expect(result.status).toBe("generated");
    expect(onToast).toHaveBeenCalledTimes(1);
    expect(onToast).toHaveBeenCalledWith({ kind: "success", messageKey: "toastSfxGenerated" });
    expect(onChime).toHaveBeenCalledTimes(1);
    expect(onChime).toHaveBeenCalledWith("success");
  });

  it("still runs when prepareChime throws", async () => {
    const { feedback, onToast } = feedbackSpy();
    const result = await runSfxExplicitGenerate({
      feedback,
      prepareChime: () => {
        throw new Error("audio unavailable");
      },
      request: async () => ({ mode: "generated", response: JSON.stringify(recipe) }),
      render: async () => rendered(),
      isTokenCurrent: () => true,
      isSnapshotCurrent: () => true,
      onResponse: () => snapshot,
    });
    expect(result.status).toBe("generated");
    expect(onToast).toHaveBeenCalledWith({ kind: "success", messageKey: "toastSfxGenerated" });
  });

  it("reports provider, input and generic request failures once", async () => {
    const cases: Array<[unknown, string]> = [
      [new SfxUiError("E_SFX_INPUT"), "toastFailureInput"],
      [new SfxUiError("E_SFX_PROVIDER_FAILED"), "toastFailureProvider"],
      [new Error("raw response"), "toastFailureGeneric"],
    ];
    for (const [error, messageKey] of cases) {
      const { feedback, onToast, onChime } = feedbackSpy();
      const result = await runSfxExplicitGenerate({
        feedback,
        request: async () => {
          throw error;
        },
        render: async () => rendered(),
        isTokenCurrent: () => true,
        isSnapshotCurrent: () => true,
        onResponse: () => snapshot,
      });
      expect(result).toEqual({ status: "requestFailed", error });
      expect(onToast).toHaveBeenCalledTimes(1);
      expect(onToast).toHaveBeenCalledWith({ kind: "failure", messageKey });
      expect(onChime).toHaveBeenCalledTimes(1);
      expect(onChime).toHaveBeenCalledWith("failure");
    }
  });

  it("reports parse, recipe validation and render failures once without success", async () => {
    const cases: Array<[SfxRenderAttempt, string]> = [
      [invalid("E_SFX_PARSE"), "toastFailureParse"],
      [invalid("E_SFX_VERSION"), "toastFailureRecipeValidation"],
      [invalid("E_SFX_SHAPE"), "toastFailureRecipeValidation"],
      [invalid("E_SFX_RANGE"), "toastFailureRecipeValidation"],
      [invalid("E_SFX_INVARIANT"), "toastFailureRecipeValidation"],
      [
        {
          status: "failed",
          snapshot,
          error: new SfxError("E_SFX_RENDER_FAILED", "raw detail"),
        },
        "toastFailureRecipeRender",
      ],
      [
        {
          status: "failed",
          snapshot,
          error: new SfxError("E_SFX_RENDER_UNAVAILABLE", "raw detail"),
        },
        "toastFailureRecipeRender",
      ],
      [{ status: "failed", snapshot, error: new Error("raw detail") }, "toastFailureGeneric"],
    ];
    for (const [attempt, messageKey] of cases) {
      const { feedback, onToast, onChime } = feedbackSpy();
      const result = await runSfxExplicitGenerate({
        feedback,
        request: async () => ({ mode: "generated", response: JSON.stringify(recipe) }),
        render: async () => attempt,
        isTokenCurrent: () => true,
        isSnapshotCurrent: () => true,
        onResponse: () => snapshot,
      });
      expect(result.status).toBe("generated");
      expect(onToast).toHaveBeenCalledTimes(1);
      expect(onToast).toHaveBeenCalledWith({ kind: "failure", messageKey });
      expect(onChime).toHaveBeenCalledTimes(1);
      expect(onChime).toHaveBeenCalledWith("failure");
    }
  });

  it("drops stale request and render results without notifying", async () => {
    const { feedback, onToast, onChime } = feedbackSpy();
    let tokenCurrent = false;
    const onResponse = vi.fn(() => snapshot);
    const render = vi.fn(async () => rendered());
    await expect(
      runSfxExplicitGenerate({
        feedback,
        request: async () => ({ mode: "generated", response: JSON.stringify(recipe) }),
        render,
        isTokenCurrent: () => tokenCurrent,
        isSnapshotCurrent: () => true,
        onResponse,
      }),
    ).resolves.toEqual({ status: "discarded" });
    expect(onResponse).not.toHaveBeenCalled();
    expect(render).not.toHaveBeenCalled();

    tokenCurrent = true;
    await expect(
      runSfxExplicitGenerate({
        feedback,
        request: async () => ({ mode: "generated", response: JSON.stringify(recipe) }),
        render: async () => rendered(),
        isTokenCurrent: () => true,
        isSnapshotCurrent: () => false,
        onResponse: () => snapshot,
      }),
    ).resolves.toEqual({ status: "discarded" });
    expect(onToast).not.toHaveBeenCalled();
    expect(onChime).not.toHaveBeenCalled();
  });

  it("discards a failed request when the token is stale", async () => {
    const { feedback, onToast } = feedbackSpy();
    const result = await runSfxExplicitGenerate({
      feedback,
      request: async () => {
        throw new SfxUiError("E_SFX_PROVIDER_FAILED");
      },
      render: async () => rendered(),
      isTokenCurrent: () => false,
      isSnapshotCurrent: () => true,
      onResponse: () => snapshot,
    });
    expect(result).toEqual({ status: "discarded" });
    expect(onToast).not.toHaveBeenCalled();
  });

  it("does not let throwing feedback callbacks block the flow", async () => {
    const result = await runSfxExplicitGenerate({
      feedback: {
        onToast: () => {
          throw new Error("toast failed");
        },
        onChime: () => {
          throw new Error("chime failed");
        },
      },
      request: async () => ({ mode: "generated", response: JSON.stringify(recipe) }),
      render: async () => rendered(),
      isTokenCurrent: () => true,
      isSnapshotCurrent: () => true,
      onResponse: () => snapshot,
    });
    expect(result.status).toBe("generated");
  });
});

describe("SFX explicit Validate and Render flow", () => {
  it("unlocks audio before rendering and reports success once", async () => {
    const { feedback, onToast, onChime } = feedbackSpy();
    const order: string[] = [];
    const pending = runSfxExplicitValidateAndRender({
      feedback,
      snapshot,
      prepareChime: () => order.push("prepare"),
      render: async () => {
        order.push("render");
        return rendered();
      },
      isTokenCurrent: () => true,
      isSnapshotCurrent: () => true,
    });
    expect(order).toEqual(["prepare", "render"]);
    const attempt = await pending;
    expect(attempt?.status).toBe("rendered");
    expect(onToast).toHaveBeenCalledTimes(1);
    expect(onToast).toHaveBeenCalledWith({ kind: "success", messageKey: "toastSfxRendered" });
    expect(onChime).toHaveBeenCalledTimes(1);
    expect(onChime).toHaveBeenCalledWith("success");
  });

  it("reports parse, validation and render failures once", async () => {
    const cases: Array<[SfxRenderAttempt, string]> = [
      [invalid("E_SFX_PARSE"), "toastFailureParse"],
      [invalid("E_SFX_RANGE"), "toastFailureRecipeValidation"],
      [
        { status: "failed", snapshot, error: new SfxError("E_SFX_RENDER_FAILED", "raw") },
        "toastFailureRecipeRender",
      ],
      [
        { status: "failed", snapshot, error: new SfxError("E_SFX_RENDER_UNAVAILABLE", "raw") },
        "toastFailureRecipeRender",
      ],
      [{ status: "failed", snapshot, error: "raw" }, "toastFailureGeneric"],
    ];
    for (const [attempt, messageKey] of cases) {
      const { feedback, onToast, onChime } = feedbackSpy();
      const result = await runSfxExplicitValidateAndRender({
        feedback,
        snapshot,
        render: async () => attempt,
        isTokenCurrent: () => true,
        isSnapshotCurrent: () => true,
      });
      expect(result?.status).toBe(attempt.status);
      expect(onToast).toHaveBeenCalledTimes(1);
      expect(onToast).toHaveBeenCalledWith({ kind: "failure", messageKey });
      expect(onChime).toHaveBeenCalledTimes(1);
      expect(onChime).toHaveBeenCalledWith("failure");
    }
  });

  it("dropped stale validate/render results stay silent", async () => {
    const { feedback, onToast, onChime } = feedbackSpy();
    await expect(
      runSfxExplicitValidateAndRender({
        feedback,
        snapshot,
        render: async () => rendered(),
        isTokenCurrent: () => false,
        isSnapshotCurrent: () => true,
      }),
    ).resolves.toBeNull();
    await expect(
      runSfxExplicitValidateAndRender({
        feedback,
        snapshot,
        render: async () => invalid("E_SFX_PARSE"),
        isTokenCurrent: () => true,
        isSnapshotCurrent: () => false,
      }),
    ).resolves.toBeNull();
    expect(onToast).not.toHaveBeenCalled();
    expect(onChime).not.toHaveBeenCalled();
  });
});

describe("SFX feedback helpers", () => {
  it("extracts attempt outcomes and swallows prepare errors", () => {
    expect(sfxAttemptOutcome(rendered())).toEqual({ status: "success" });
    expect(sfxAttemptOutcome(invalid("E_SFX_PARSE"))).toMatchObject({ status: "invalid" });
    expect(
      sfxAttemptOutcome({
        status: "failed",
        snapshot,
        error: new SfxError("E_SFX_RENDER_FAILED", "raw"),
      }),
    ).toMatchObject({ status: "failed" });
    expect(() =>
      prepareSfxChime(() => {
        throw new Error("audio unavailable");
      }),
    ).not.toThrow();
  });
});
