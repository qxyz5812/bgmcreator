import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  parseAndValidateSfxRecipe,
  type SfxNoiseLayer,
  type SfxRecipe,
  type SfxToneLayer,
} from "./audio/sfx";
import {
  SFX_AUTO_RENDER_DEBOUNCE_MS,
  SFX_DEFAULT_LOWPASS_HZ,
  SFX_DEFAULT_NOISE_LAYER,
  SFX_DEFAULT_TONE_LAYER,
  addSfxLayer,
  canEditSfxForm,
  clearSfxLayerLowpass,
  createSfxAttemptTokens,
  createSfxAutoRenderController,
  createSfxAutoRenderSession,
  editSfxNumberField,
  enableSfxLayerLowpass,
  formatSfxRecipeJson,
  moveSfxLayer,
  parseSfxNumberInput,
  removeSfxLayer,
  setSfxLayerKind,
  setSfxLayerNumberField,
  setSfxLayerWaveform,
  setSfxSeed,
  sfxSnapshotMatches,
  type SfxAutoPhase,
} from "./sfxEditor";
import { isSfxResultCurrent, sfxInputSnapshot, type SfxRenderAttempt } from "./sfxUi";

function baseRecipe(): SfxRecipe {
  return {
    recipe_version: "1.1",
    seed: 42,
    layers: [
      {
        kind: "tone",
        waveform: "sine",
        start_ms: 0,
        duration_ms: 100,
        frequency_start_hz: 660,
        frequency_end_hz: 880,
        gain: 0.18,
        attack_ms: 3,
        release_ms: 35,
      },
      {
        kind: "noise",
        start_ms: 0,
        duration_ms: 24,
        gain: 0.06,
        attack_ms: 0,
        release_ms: 18,
      },
    ],
  };
}

function valid(recipe: SfxRecipe): boolean {
  return parseAndValidateSfxRecipe(JSON.stringify(recipe)).ok;
}

describe("SFX recipe parameter editing", () => {
  it("uses valid default layers for tone and noise", () => {
    expect(valid({ recipe_version: "1.1", seed: 0, layers: [{ ...SFX_DEFAULT_TONE_LAYER }] })).toBe(
      true,
    );
    expect(
      valid({ recipe_version: "1.1", seed: 0, layers: [{ ...SFX_DEFAULT_NOISE_LAYER }] }),
    ).toBe(true);
    expect(Object.hasOwn(SFX_DEFAULT_TONE_LAYER, "lowpass_hz")).toBe(false);
    expect(Object.hasOwn(SFX_DEFAULT_NOISE_LAYER, "lowpass_hz")).toBe(false);
    expect(SFX_DEFAULT_TONE_LAYER).toEqual({
      kind: "tone",
      waveform: "sine",
      start_ms: 0,
      duration_ms: 100,
      frequency_start_hz: 440,
      frequency_end_hz: 440,
      gain: 0.1,
      attack_ms: 0,
      release_ms: 10,
    });
    expect(SFX_DEFAULT_NOISE_LAYER).toEqual({
      kind: "noise",
      start_ms: 0,
      duration_ms: 60,
      gain: 0.06,
      attack_ms: 0,
      release_ms: 10,
    });
  });

  it("adds default layers at the end, caps at four, and never mutates the input", () => {
    const recipe = baseRecipe();
    const snapshot = JSON.stringify(recipe);
    const third = addSfxLayer(recipe, "tone");
    expect(third.layers).toHaveLength(3);
    expect(third.layers[2]).toEqual(SFX_DEFAULT_TONE_LAYER);
    expect(valid(third)).toBe(true);
    const fourth = addSfxLayer(third, "noise");
    expect(fourth.layers).toHaveLength(4);
    expect(fourth.layers[3]).toEqual(SFX_DEFAULT_NOISE_LAYER);
    expect(valid(fourth)).toBe(true);
    expect(addSfxLayer(fourth, "tone")).toBe(fourth);
    expect(JSON.stringify(recipe)).toBe(snapshot);
  });

  it("removes layers while keeping order and never removes the last layer", () => {
    const recipe = baseRecipe();
    const single = removeSfxLayer(recipe, 0);
    expect(single.layers).toEqual([recipe.layers[1]]);
    expect(removeSfxLayer(single, 0)).toBe(single);
    expect(removeSfxLayer(recipe, 5)).toBe(recipe);
    const three = addSfxLayer(recipe, "tone");
    const removed = removeSfxLayer(three, 1);
    expect(removed.layers[0]).toEqual(recipe.layers[0]);
    expect(removed.layers[1]).toEqual(SFX_DEFAULT_TONE_LAYER);
  });

  it("moves layers up and down so noise layer indices follow the new order", () => {
    const recipe = baseRecipe();
    expect(moveSfxLayer(recipe, 0, -1)).toBe(recipe);
    expect(moveSfxLayer(recipe, 1, 1)).toBe(recipe);
    const swapped = moveSfxLayer(recipe, 1, -1);
    expect(swapped.layers[0]).toEqual(recipe.layers[1]);
    expect(swapped.layers[1]).toEqual(recipe.layers[0]);
    const noiseAfter = swapped.layers.findIndex((layer) => layer.kind === "noise");
    expect(noiseAfter).toBe(0);
    expect(valid(swapped)).toBe(true);
    expect(moveSfxLayer(swapped, 0, 1).layers).toEqual(recipe.layers);
  });

  it("switches kind by dropping or adding exactly the tone fields", () => {
    const recipe = baseRecipe();
    const toneToNoise = setSfxLayerKind(recipe, 0, "noise");
    const toneAsNoise = toneToNoise.layers[0]!;
    expect(toneAsNoise).toEqual({
      kind: "noise",
      start_ms: 0,
      duration_ms: 100,
      gain: 0.18,
      attack_ms: 3,
      release_ms: 35,
    });
    expect(Object.keys(toneAsNoise).sort()).toEqual(
      ["attack_ms", "duration_ms", "gain", "kind", "release_ms", "start_ms"].sort(),
    );
    expect(valid(toneToNoise)).toBe(true);

    const noiseToTone = setSfxLayerKind(recipe, 1, "tone");
    expect(noiseToTone.layers[1]).toEqual({
      kind: "tone",
      waveform: "sine",
      start_ms: 0,
      duration_ms: 24,
      frequency_start_hz: 440,
      frequency_end_hz: 440,
      gain: 0.06,
      attack_ms: 0,
      release_ms: 18,
    });
    expect(setSfxLayerKind(recipe, 0, "tone")).toBe(recipe);
    expect(setSfxLayerKind(recipe, 9, "noise")).toBe(recipe);
  });

  it("edits seed, tone fields, waveform, and ignores frequency edits on noise layers", () => {
    const recipe = baseRecipe();
    expect(setSfxSeed(recipe, 7).seed).toBe(7);
    expect(recipe.seed).toBe(42);

    const updated = setSfxLayerNumberField(recipe, 0, "duration_ms", 120);
    expect((updated.layers[0] as SfxToneLayer).duration_ms).toBe(120);
    expect((recipe.layers[0] as SfxToneLayer).duration_ms).toBe(100);

    const frequency = setSfxLayerNumberField(recipe, 0, "frequency_start_hz", 500);
    expect((frequency.layers[0] as SfxToneLayer).frequency_start_hz).toBe(500);
    expect(setSfxLayerNumberField(recipe, 1, "frequency_start_hz", 500)).toBe(recipe);

    const waveform = setSfxLayerWaveform(recipe, 0, "square");
    expect((waveform.layers[0] as SfxToneLayer).waveform).toBe("square");
    expect(setSfxLayerWaveform(recipe, 1, "square")).toBe(recipe);
    expect(setSfxLayerWaveform(recipe, 0, "sine")).toBe(recipe);
  });

  it("keeps invalid edits in the recipe for the validator instead of clamping or filling fields", () => {
    const invalid = setSfxLayerNumberField(baseRecipe(), 0, "duration_ms", 0);
    expect((invalid.layers[0] as SfxToneLayer).duration_ms).toBe(0);
    const result = parseAndValidateSfxRecipe(formatSfxRecipeJson(invalid));
    expect(result.ok).toBe(false);
    const invalidGain = setSfxLayerNumberField(baseRecipe(), 0, "gain", 0.9);
    expect((invalidGain.layers[0] as SfxToneLayer).gain).toBe(0.9);
    const noise = setSfxLayerNumberField(
      baseRecipe(),
      1,
      "duration_ms",
      10,
    ).layers[1] as SfxNoiseLayer;
    expect(noise.duration_ms).toBe(10);
  });

  it("enables, edits and clears optional lowpass_hz on tone and noise layers", () => {
    const recipe = baseRecipe();
    expect(SFX_DEFAULT_LOWPASS_HZ).toBe(4000);

    const enabledTone = enableSfxLayerLowpass(recipe, 0);
    expect(enabledTone.layers[0]!.lowpass_hz).toBe(4000);
    expect(enabledTone.layers[1]!.lowpass_hz).toBeUndefined();
    expect(valid(enabledTone)).toBe(true);
    expect(enableSfxLayerLowpass(enabledTone, 0)).toBe(enabledTone);

    const editedTone = setSfxLayerNumberField(enabledTone, 0, "lowpass_hz", 20);
    expect(editedTone.layers[0]!.lowpass_hz).toBe(20);
    expect(valid(editedTone)).toBe(true);
    const endpoint = setSfxLayerNumberField(enabledTone, 0, "lowpass_hz", 16000);
    expect(valid(endpoint)).toBe(true);
    const invalid = setSfxLayerNumberField(enabledTone, 0, "lowpass_hz", 19);
    expect(invalid.layers[0]!.lowpass_hz).toBe(19);
    expect(valid(invalid)).toBe(false);
    const otherInvalid = setSfxLayerNumberField(enabledTone, 0, "lowpass_hz", 0);
    expect(otherInvalid.layers[0]!.lowpass_hz).toBe(0);
    expect(valid(otherInvalid)).toBe(false);

    const clearedTone = clearSfxLayerLowpass(editedTone, 0);
    expect(Object.hasOwn(clearedTone.layers[0]!, "lowpass_hz")).toBe(false);
    expect(JSON.stringify(clearedTone)).not.toContain("lowpass_hz");
    expect(valid(clearedTone)).toBe(true);
    expect(clearSfxLayerLowpass(clearedTone, 0)).toBe(clearedTone);

    const enabledNoise = enableSfxLayerLowpass(recipe, 1);
    expect(enabledNoise.layers[1]!.lowpass_hz).toBe(4000);
    expect(valid(enabledNoise)).toBe(true);
    expect(enableSfxLayerLowpass(recipe, 9)).toBe(recipe);
    expect(clearSfxLayerLowpass(recipe, 9)).toBe(recipe);
  });

  it("keeps lowpass_hz across kind switches and adds no lowpass to new layers", () => {
    const recipe = baseRecipe();
    const filtered = enableSfxLayerLowpass(recipe, 0);
    const asNoise = setSfxLayerKind(filtered, 0, "noise");
    expect(asNoise.layers[0]).toMatchObject({ kind: "noise", lowpass_hz: 4000 });
    expect(valid(asNoise)).toBe(true);
    const asTone = setSfxLayerKind(asNoise, 0, "tone");
    expect(asTone.layers[0]).toMatchObject({ kind: "tone", lowpass_hz: 4000 });
    expect(valid(asTone)).toBe(true);

    const addedTone = addSfxLayer(recipe, "tone");
    expect(Object.hasOwn(addedTone.layers.at(-1)!, "lowpass_hz")).toBe(false);
    const addedNoise = addSfxLayer(recipe, "noise");
    expect(Object.hasOwn(addedNoise.layers.at(-1)!, "lowpass_hz")).toBe(false);
  });

  it("reports temporary lowpass number text as invalid input without writing or clamping", () => {
    const recipe = enableSfxLayerLowpass(baseRecipe(), 0);
    const text = formatSfxRecipeJson(recipe);
    const apply = (current: SfxRecipe, value: number) =>
      setSfxLayerNumberField(current, 0, "lowpass_hz", value);
    const changed = editSfxNumberField(recipe, text, apply, "1200");
    expect(changed.status).toBe("changed");
    if (changed.status === "changed") {
      expect(changed.recipe.layers[0]!.lowpass_hz).toBe(1200);
    }
    for (const raw of ["", "  ", "abc", "1e400", "NaN"]) {
      expect(editSfxNumberField(recipe, text, apply, raw), raw).toEqual({
        status: "invalid-input",
      });
    }
  });

  it("formats deterministic JSON text", () => {
    const recipe = baseRecipe();
    expect(formatSfxRecipeJson(recipe)).toBe(JSON.stringify(recipe, null, 2));
    expect(formatSfxRecipeJson(recipe)).toBe(formatSfxRecipeJson(baseRecipe()));
  });
});

describe("SFX parameter number input", () => {
  it("accepts only finite JSON number text and rejects temporary invalid text", () => {
    expect(parseSfxNumberInput("42")).toEqual({ ok: true, value: 42 });
    expect(parseSfxNumberInput(" 0.5 ")).toEqual({ ok: true, value: 0.5 });
    expect(parseSfxNumberInput("1e3")).toEqual({ ok: true, value: 1000 });
    expect(parseSfxNumberInput("-1")).toEqual({ ok: true, value: -1 });
    for (const invalid of ["", "  ", "abc", "0x10", "NaN", "Infinity", "1.2.3", "1,5", "null"]) {
      expect(parseSfxNumberInput(invalid), invalid).toEqual({ ok: false });
    }
  });

  it("reports changed, unchanged, and invalid-input edits without mutating the recipe", () => {
    const recipe = baseRecipe();
    const text = formatSfxRecipeJson(recipe);
    const changed = editSfxNumberField(recipe, text, setSfxSeed, "7");
    expect(changed).toEqual({
      status: "changed",
      recipe: { ...recipe, seed: 7 },
      text: formatSfxRecipeJson({ ...recipe, seed: 7 }),
    });
    expect(
      editSfxNumberField(recipe, text, setSfxSeed, "42"),
    ).toEqual({ status: "unchanged", recipe: { ...recipe, seed: 42 }, text });
    expect(editSfxNumberField(recipe, text, setSfxSeed, "")).toEqual({
      status: "invalid-input",
    });
    expect(editSfxNumberField(recipe, text, setSfxSeed, "abc")).toEqual({
      status: "invalid-input",
    });
  });
});

describe("SFX form/JSON synchronization predicates", () => {
  it("allows form editing only when a validated recipe matches the current JSON text", () => {
    const recipe = baseRecipe();
    const text = formatSfxRecipeJson(recipe);
    expect(canEditSfxForm(text, text, recipe)).toBe(true);
    expect(canEditSfxForm(`${text} `, text, recipe)).toBe(false);
    expect(canEditSfxForm(text, null, recipe)).toBe(false);
    expect(canEditSfxForm(text, text, null)).toBe(false);
    expect(canEditSfxForm("", "", null)).toBe(false);
  });
});

describe("SFX result staleness composition", () => {
  it("treats auto pending/in-flight, invalid drafts, and blocked failures as stale until the snapshot returns", () => {
    const snapshot = sfxInputSnapshot("confirm", formatSfxRecipeJson(baseRecipe()));
    const edited = sfxInputSnapshot("confirm", formatSfxRecipeJson(setSfxSeed(baseRecipe(), 7)));
    // Current when idle and matching.
    expect(isSfxResultCurrent(snapshot, snapshot, false, false, false)).toBe(true);
    // Debouncing or rendering automatically makes the previous result stale.
    expect(isSfxResultCurrent(snapshot, snapshot, true, false, false)).toBe(false);
    // Editing the recipe makes the previous snapshot stale.
    expect(isSfxResultCurrent(snapshot, edited, false, false, false)).toBe(false);
    // A failed explicit or auto attempt blocks the previous result.
    expect(isSfxResultCurrent(snapshot, snapshot, false, true, false)).toBe(false);
    // Returning to the exact snapshot text after an intervening edit restores current.
    expect(isSfxResultCurrent(snapshot, snapshot, false, true, true)).toBe(true);
    expect(
      isSfxResultCurrent(snapshot, sfxInputSnapshot("confirm", `${snapshot.recipeText} `), false, true, true),
    ).toBe(false);
  });
});

describe("SFX attempt tokens", () => {
  it("assigns monotonic tokens and invalidates older ones", () => {
    const tokens = createSfxAttemptTokens();
    const first = tokens.begin();
    const second = tokens.begin();
    expect(second).toBeGreaterThan(first);
    expect(tokens.isCurrent(second)).toBe(true);
    expect(tokens.isCurrent(first)).toBe(false);
    const invalidated = tokens.invalidate();
    expect(tokens.isCurrent(second)).toBe(false);
    expect(tokens.current()).toBe(invalidated);
  });

  it("compares description and recipeText snapshots exactly", () => {
    const snapshot = sfxInputSnapshot("confirm", "{}");
    expect(sfxSnapshotMatches(snapshot, sfxInputSnapshot("confirm", "{}"))).toBe(true);
    expect(sfxSnapshotMatches(snapshot, sfxInputSnapshot("cancel", "{}"))).toBe(false);
    expect(sfxSnapshotMatches(snapshot, sfxInputSnapshot("confirm", "{ }"))).toBe(false);
  });
});

function renderedAttempt(snapshot: { description: string; recipeText: string }): SfxRenderAttempt {
  const recipe = parseAndValidateSfxRecipe(snapshot.recipeText);
  if (!recipe.ok) throw new Error("fixture must be valid");
  return {
    status: "rendered",
    result: {
      recipe: recipe.recipe,
      render: {
        buffer: {} as AudioBuffer,
        sample_rate: 44100,
        channels: 2,
        frames: 2205,
        duration_ms: 50,
      },
      snapshot,
    },
  };
}

function createSessionHarness(overrides: {
  renderText?: (snapshot: { description: string; recipeText: string }) => Promise<SfxRenderAttempt>;
  tokens?: ReturnType<typeof createSfxAttemptTokens>;
} = {}) {
  const phases: SfxAutoPhase[] = [];
  const outcomes: SfxRenderAttempt[] = [];
  let current = sfxInputSnapshot("", "");
  const tokens = overrides.tokens ?? createSfxAttemptTokens();
  const renderText =
    overrides.renderText ?? (async (snapshot) => renderedAttempt(snapshot));
  const session = createSfxAutoRenderSession({
    tokens,
    renderText,
    getCurrentSnapshot: () => current,
    onPhase: (phase) => phases.push(phase),
    onOutcome: (outcome) => outcomes.push(outcome),
  });
  return {
    session,
    tokens,
    phases,
    outcomes,
    setCurrent(snapshot: { description: string; recipeText: string }) {
      current = snapshot;
    },
  };
}

describe("SFX automatic render session", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("exports the 250 ms debounce and renders once after the delay", async () => {
    expect(SFX_AUTO_RENDER_DEBOUNCE_MS).toBe(250);
    const recipeText = formatSfxRecipeJson(baseRecipe());
    const snapshot = sfxInputSnapshot("confirm", recipeText);
    const renderText = vi.fn(async (input: typeof snapshot) => renderedAttempt(input));
    const harness = createSessionHarness({ renderText });
    harness.setCurrent(snapshot);

    harness.session.schedule(snapshot);
    expect(harness.phases).toEqual(["pending"]);
    await vi.advanceTimersByTimeAsync(249);
    expect(renderText).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(renderText).toHaveBeenCalledTimes(1);
    expect(renderText).toHaveBeenCalledWith(snapshot);
    expect(harness.phases).toEqual(["pending", "running", "idle"]);
    expect(harness.outcomes).toHaveLength(1);
    expect(harness.outcomes[0]!.status).toBe("rendered");
  });

  it("resets the debounce timer on every edit and only renders the latest snapshot", async () => {
    const firstText = formatSfxRecipeJson(setSfxSeed(baseRecipe(), 1));
    const secondText = formatSfxRecipeJson(setSfxSeed(baseRecipe(), 2));
    const renderText = vi.fn(async (input: { description: string; recipeText: string }) =>
      renderedAttempt(input),
    );
    const harness = createSessionHarness({ renderText });

    harness.session.schedule(sfxInputSnapshot("confirm", firstText));
    await vi.advanceTimersByTimeAsync(200);
    harness.setCurrent(sfxInputSnapshot("confirm", secondText));
    harness.session.schedule(sfxInputSnapshot("confirm", secondText));
    await vi.advanceTimersByTimeAsync(249);
    expect(renderText).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(renderText).toHaveBeenCalledTimes(1);
    expect(renderText).toHaveBeenCalledWith(sfxInputSnapshot("confirm", secondText));
  });

  it("invalidates an in-flight auto render when a newer edit or token is scheduled", async () => {
    let resolveFirst: (attempt: SfxRenderAttempt) => void = () => {};
    const firstText = formatSfxRecipeJson(setSfxSeed(baseRecipe(), 1));
    const secondText = formatSfxRecipeJson(setSfxSeed(baseRecipe(), 2));
    const renderText = vi.fn((input: { description: string; recipeText: string }) => {
      if (input.recipeText === firstText) {
        return new Promise<SfxRenderAttempt>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve(renderedAttempt(input));
    });
    const harness = createSessionHarness({ renderText });

    harness.setCurrent(sfxInputSnapshot("confirm", firstText));
    harness.session.schedule(sfxInputSnapshot("confirm", firstText));
    await vi.advanceTimersByTimeAsync(250);
    expect(renderText).toHaveBeenCalledTimes(1);

    harness.setCurrent(sfxInputSnapshot("confirm", secondText));
    harness.session.schedule(sfxInputSnapshot("confirm", secondText));
    resolveFirst(renderedAttempt(sfxInputSnapshot("confirm", firstText)));
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.outcomes).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(250);
    expect(harness.outcomes).toHaveLength(1);
    expect(harness.outcomes[0]!.status).toBe("rendered");
    if (harness.outcomes[0]!.status === "rendered") {
      expect(harness.outcomes[0]!.result.snapshot.recipeText).toBe(secondText);
    }
  });

  it("discards a completed render when the current snapshot no longer matches", async () => {
    const recipeText = formatSfxRecipeJson(baseRecipe());
    const snapshot = sfxInputSnapshot("confirm", recipeText);
    const harness = createSessionHarness();
    harness.setCurrent(snapshot);
    harness.session.schedule(snapshot);
    harness.setCurrent(sfxInputSnapshot("changed description", recipeText));
    await vi.advanceTimersByTimeAsync(250);
    expect(harness.outcomes).toHaveLength(0);
    expect(harness.session.phase()).toBe("idle");
  });

  it("delivers invalid and failed attempts instead of rendering them", async () => {
    const invalidText = formatSfxRecipeJson(setSfxSeed(baseRecipe(), 1));
    const renderText = vi.fn(async (input: { description: string; recipeText: string }) => {
      if (input.recipeText === invalidText) {
        return {
          status: "invalid",
          snapshot: input,
          issues: [{ code: "E_SFX_INPUT", path: "/x", message: "bad" }],
        } satisfies SfxRenderAttempt;
      }
      return { status: "failed", snapshot: input, error: { code: "E_SFX_RENDER_FAILED" } } as SfxRenderAttempt;
    });
    const harness = createSessionHarness({ renderText });
    const invalidSnapshot = sfxInputSnapshot("confirm", invalidText);
    harness.setCurrent(invalidSnapshot);
    harness.session.schedule(invalidSnapshot);
    await vi.advanceTimersByTimeAsync(250);
    expect(harness.outcomes).toHaveLength(1);
    expect(harness.outcomes[0]!.status).toBe("invalid");

    const failedSnapshot = sfxInputSnapshot("confirm", formatSfxRecipeJson(baseRecipe()));
    harness.setCurrent(failedSnapshot);
    harness.session.schedule(failedSnapshot);
    await vi.advanceTimersByTimeAsync(250);
    expect(harness.outcomes).toHaveLength(2);
    expect(harness.outcomes[1]!.status).toBe("failed");
  });

  it("cancels, invalidates, and disposes pending and in-flight work without late callbacks", async () => {
    let resolveAttempt: (attempt: SfxRenderAttempt) => void = () => {};
    const recipeText = formatSfxRecipeJson(baseRecipe());
    const snapshot = sfxInputSnapshot("confirm", recipeText);
    const renderText = vi.fn(
      () =>
        new Promise<SfxRenderAttempt>((resolve) => {
          resolveAttempt = resolve;
        }),
    );
    const harness = createSessionHarness({ renderText });
    harness.setCurrent(snapshot);

    harness.session.schedule(snapshot);
    harness.session.cancel();
    await vi.advanceTimersByTimeAsync(1000);
    expect(renderText).not.toHaveBeenCalled();
    expect(harness.phases).toEqual(["pending", "idle"]);

    harness.session.schedule(snapshot);
    await vi.advanceTimersByTimeAsync(250);
    expect(renderText).toHaveBeenCalledTimes(1);
    harness.session.dispose();
    resolveAttempt(renderedAttempt(snapshot));
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.outcomes).toHaveLength(0);
  });

  it("honors an explicitly begun token from an explicit operation", async () => {
    let resolveAttempt: (attempt: SfxRenderAttempt) => void = () => {};
    const recipeText = formatSfxRecipeJson(baseRecipe());
    const snapshot = sfxInputSnapshot("confirm", recipeText);
    const tokens = createSfxAttemptTokens();
    const renderText = vi.fn(
      () =>
        new Promise<SfxRenderAttempt>((resolve) => {
          resolveAttempt = resolve;
        }),
    );
    const harness = createSessionHarness({ renderText, tokens });
    harness.setCurrent(snapshot);
    harness.session.schedule(snapshot);
    await vi.advanceTimersByTimeAsync(250);
    tokens.begin();
    resolveAttempt(renderedAttempt(snapshot));
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.outcomes).toHaveLength(0);
  });
});

describe("SFX automatic render lifecycle (StrictMode-safe controller)", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function createControllerHarness(overrides: {
    tokens?: ReturnType<typeof createSfxAttemptTokens>;
    renderText?: (snapshot: { description: string; recipeText: string }) => Promise<SfxRenderAttempt>;
  } = {}) {
    const phases: SfxAutoPhase[] = [];
    const outcomes: SfxRenderAttempt[] = [];
    let current = sfxInputSnapshot("", "");
    const tokens = overrides.tokens ?? createSfxAttemptTokens();
    const renderText = overrides.renderText ?? (async (input: typeof current) => renderedAttempt(input));
    const controller = createSfxAutoRenderController({
      tokens,
      renderText,
      getCurrentSnapshot: () => current,
      onPhase: (phase) => phases.push(phase),
      onOutcome: (outcome) => outcomes.push(outcome),
    });
    return {
      controller,
      tokens,
      phases,
      outcomes,
      setCurrent(snapshot: { description: string; recipeText: string }) {
        current = snapshot;
      },
    };
  }

  it("still schedules automatic rendering after a StrictMode setup→cleanup→setup cycle", async () => {
    const recipeText = formatSfxRecipeJson(baseRecipe());
    const snapshot = sfxInputSnapshot("confirm", recipeText);
    const renderText = vi.fn(async (input: { description: string; recipeText: string }) =>
      renderedAttempt(input),
    );
    const harness = createControllerHarness({ renderText });
    harness.setCurrent(snapshot);

    // Simulate React StrictMode mount effect: setup → cleanup → setup.
    const disconnectFirst = harness.controller.connect();
    disconnectFirst();
    const disconnectSecond = harness.controller.connect();

    harness.controller.session().schedule(snapshot);
    expect(harness.phases).toEqual(["pending"]);
    await vi.advanceTimersByTimeAsync(250);
    expect(renderText).toHaveBeenCalledTimes(1);
    expect(harness.outcomes).toHaveLength(1);
    expect(harness.outcomes[0]!.status).toBe("rendered");
    disconnectSecond();
  });

  it("replaces a lazily created session when the mount effect connects", async () => {
    const recipeText = formatSfxRecipeJson(baseRecipe());
    const snapshot = sfxInputSnapshot("confirm", recipeText);
    const renderText = vi.fn(async (input: { description: string; recipeText: string }) =>
      renderedAttempt(input),
    );
    const harness = createControllerHarness({ renderText });
    harness.setCurrent(snapshot);

    // A handler before the effect runs creates a session on demand.
    harness.controller.session().schedule(snapshot);
    const disconnect = harness.controller.connect();
    // The first session is disposed, so its timer no longer fires.
    await vi.advanceTimersByTimeAsync(250);
    expect(harness.outcomes).toHaveLength(0);

    harness.controller.session().schedule(snapshot);
    await vi.advanceTimersByTimeAsync(250);
    expect(renderText).toHaveBeenCalledTimes(1);
    expect(harness.outcomes).toHaveLength(1);
    disconnect();
  });

  it("deactivation cancels only pending/in-flight auto work and keeps explicit operation tokens current", async () => {
    const recipeText = formatSfxRecipeJson(baseRecipe());
    const snapshot = sfxInputSnapshot("confirm", recipeText);
    const harness = createControllerHarness();
    harness.setCurrent(snapshot);
    const disconnect = harness.controller.connect();

    // A pending debounce exists and an explicit Generate / Validate token is in flight.
    harness.controller.session().schedule(snapshot);
    const explicitToken = harness.tokens.begin();

    // Tab deactivation cancels the pending debounce but must not invalidate the explicit token.
    harness.controller.session().cancel();
    expect(harness.tokens.isCurrent(explicitToken)).toBe(true);
    await vi.advanceTimersByTimeAsync(250);
    expect(harness.outcomes).toHaveLength(0);

    // Cleanup on unmount likewise must not invalidate the explicit token.
    disconnect();
    expect(harness.tokens.isCurrent(explicitToken)).toBe(true);
  });

  it("canceling deactivation discards an in-flight auto render without touching explicit tokens", async () => {
    let resolveAttempt: (attempt: SfxRenderAttempt) => void = () => {};
    const recipeText = formatSfxRecipeJson(baseRecipe());
    const snapshot = sfxInputSnapshot("confirm", recipeText);
    const renderText = vi.fn(
      () =>
        new Promise<SfxRenderAttempt>((resolve) => {
          resolveAttempt = resolve;
        }),
    );
    const harness = createControllerHarness({ renderText });
    harness.setCurrent(snapshot);
    const disconnect = harness.controller.connect();
    harness.controller.session().schedule(snapshot);
    await vi.advanceTimersByTimeAsync(250);
    expect(renderText).toHaveBeenCalledTimes(1);

    harness.controller.session().cancel();
    const explicitToken = harness.tokens.begin();
    resolveAttempt(renderedAttempt(snapshot));
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.outcomes).toHaveLength(0);
    expect(harness.tokens.isCurrent(explicitToken)).toBe(true);
    disconnect();
  });
});
