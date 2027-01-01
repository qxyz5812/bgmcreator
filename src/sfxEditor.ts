import type {
  SfxLayer,
  SfxNoiseLayer,
  SfxRecipe,
  SfxToneLayer,
  SfxWaveform,
} from "./audio/sfx";
import {
  renderSfxRecipeText,
  type SfxInputSnapshot,
  type SfxRenderAttempt,
} from "./sfxUi";

/** Debounce before automatic validation/rendering of parameter form edits (ms). */
export const SFX_AUTO_RENDER_DEBOUNCE_MS = 250;

export const SFX_MIN_LAYERS = 1;
export const SFX_MAX_LAYERS = 4;
export const SFX_DEFAULT_LOWPASS_HZ = 4000;

export const SFX_DEFAULT_TONE_LAYER: SfxToneLayer = {
  kind: "tone",
  waveform: "sine",
  start_ms: 0,
  duration_ms: 100,
  frequency_start_hz: 440,
  frequency_end_hz: 440,
  gain: 0.1,
  attack_ms: 0,
  release_ms: 10,
};

export const SFX_DEFAULT_NOISE_LAYER: SfxNoiseLayer = {
  kind: "noise",
  start_ms: 0,
  duration_ms: 60,
  gain: 0.06,
  attack_ms: 0,
  release_ms: 10,
};

export type SfxLayerNumberField =
  | "start_ms"
  | "duration_ms"
  | "gain"
  | "attack_ms"
  | "release_ms"
  | "lowpass_hz"
  | "frequency_start_hz"
  | "frequency_end_hz";

export function formatSfxRecipeJson(recipe: SfxRecipe): string {
  return JSON.stringify(recipe, null, 2);
}

export function canEditSfxForm(
  recipeText: string,
  formSourceText: string | null,
  formRecipe: SfxRecipe | null,
): boolean {
  return formRecipe !== null && formSourceText !== null && recipeText === formSourceText;
}

export function setSfxSeed(recipe: SfxRecipe, seed: number): SfxRecipe {
  return { ...recipe, seed };
}

export function setSfxLayerNumberField(
  recipe: SfxRecipe,
  index: number,
  field: SfxLayerNumberField,
  value: number,
): SfxRecipe {
  const layer = recipe.layers[index];
  if (!layer) return recipe;
  if (
    (field === "frequency_start_hz" || field === "frequency_end_hz") &&
    layer.kind !== "tone"
  ) {
    return recipe;
  }
  const updated = { ...layer, [field]: value } as SfxLayer;
  return {
    ...recipe,
    layers: recipe.layers.map((item, itemIndex) => (itemIndex === index ? updated : item)),
  };
}

export function setSfxLayerWaveform(
  recipe: SfxRecipe,
  index: number,
  waveform: SfxWaveform,
): SfxRecipe {
  const layer = recipe.layers[index];
  if (!layer || layer.kind !== "tone" || layer.waveform === waveform) return recipe;
  const updated: SfxToneLayer = { ...layer, waveform };
  return {
    ...recipe,
    layers: recipe.layers.map((item, itemIndex) => (itemIndex === index ? updated : item)),
  };
}

export function setSfxLayerKind(
  recipe: SfxRecipe,
  index: number,
  kind: SfxLayer["kind"],
): SfxRecipe {
  const layer = recipe.layers[index];
  if (!layer || layer.kind === kind) return recipe;
  const lowpass = layer.lowpass_hz !== undefined ? { lowpass_hz: layer.lowpass_hz } : {};
  const updated: SfxLayer =
    kind === "noise"
      ? {
          kind: "noise",
          start_ms: layer.start_ms,
          duration_ms: layer.duration_ms,
          gain: layer.gain,
          attack_ms: layer.attack_ms,
          release_ms: layer.release_ms,
          ...lowpass,
        }
      : {
          kind: "tone",
          waveform: "sine",
          start_ms: layer.start_ms,
          duration_ms: layer.duration_ms,
          frequency_start_hz: 440,
          frequency_end_hz: 440,
          gain: layer.gain,
          attack_ms: layer.attack_ms,
          release_ms: layer.release_ms,
          ...lowpass,
        };
  return {
    ...recipe,
    layers: recipe.layers.map((item, itemIndex) => (itemIndex === index ? updated : item)),
  };
}

export function enableSfxLayerLowpass(recipe: SfxRecipe, index: number): SfxRecipe {
  const layer = recipe.layers[index];
  if (!layer || layer.lowpass_hz !== undefined) return recipe;
  return setSfxLayerNumberField(recipe, index, "lowpass_hz", SFX_DEFAULT_LOWPASS_HZ);
}

export function clearSfxLayerLowpass(recipe: SfxRecipe, index: number): SfxRecipe {
  const layer = recipe.layers[index];
  if (!layer || !Object.hasOwn(layer, "lowpass_hz")) return recipe;
  const updated = { ...layer };
  delete updated.lowpass_hz;
  return {
    ...recipe,
    layers: recipe.layers.map((item, itemIndex) => (itemIndex === index ? updated : item)),
  };
}

export function addSfxLayer(recipe: SfxRecipe, kind: SfxLayer["kind"]): SfxRecipe {
  if (recipe.layers.length >= SFX_MAX_LAYERS) return recipe;
  const layer: SfxLayer =
    kind === "tone" ? { ...SFX_DEFAULT_TONE_LAYER } : { ...SFX_DEFAULT_NOISE_LAYER };
  return { ...recipe, layers: [...recipe.layers, layer] };
}

export function removeSfxLayer(recipe: SfxRecipe, index: number): SfxRecipe {
  if (recipe.layers.length <= SFX_MIN_LAYERS) return recipe;
  if (index < 0 || index >= recipe.layers.length) return recipe;
  return { ...recipe, layers: recipe.layers.filter((_, itemIndex) => itemIndex !== index) };
}

export function moveSfxLayer(recipe: SfxRecipe, index: number, direction: -1 | 1): SfxRecipe {
  const target = index + direction;
  if (index < 0 || index >= recipe.layers.length) return recipe;
  if (target < 0 || target >= recipe.layers.length) return recipe;
  const layers = [...recipe.layers];
  const moved = layers[index]!;
  layers[index] = layers[target]!;
  layers[target] = moved;
  return { ...recipe, layers };
}

export type SfxNumberInputResult = { ok: true; value: number } | { ok: false };

/** Accepts only text that is exactly a finite JSON number once trimmed. */
export function parseSfxNumberInput(raw: string): SfxNumberInputResult {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: false };
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return { ok: false };
  }
  if (typeof value !== "number" || !Number.isFinite(value)) return { ok: false };
  return { ok: true, value };
}

export type SfxNumberFieldEdit =
  | { status: "invalid-input" }
  | { status: "unchanged"; recipe: SfxRecipe; text: string }
  | { status: "changed"; recipe: SfxRecipe; text: string };

export function editSfxNumberField(
  recipe: SfxRecipe,
  currentText: string,
  apply: (recipe: SfxRecipe, value: number) => SfxRecipe,
  raw: string,
): SfxNumberFieldEdit {
  const parsed = parseSfxNumberInput(raw);
  if (!parsed.ok) return { status: "invalid-input" };
  const next = apply(recipe, parsed.value);
  const text = formatSfxRecipeJson(next);
  if (text === currentText) return { status: "unchanged", recipe: next, text };
  return { status: "changed", recipe: next, text };
}

export type SfxAttemptTokens = {
  begin(): number;
  invalidate(): number;
  isCurrent(token: number): boolean;
  current(): number;
};

export function createSfxAttemptTokens(): SfxAttemptTokens {
  let latest = 0;
  return {
    begin() {
      latest += 1;
      return latest;
    },
    invalidate() {
      latest += 1;
      return latest;
    },
    isCurrent(token) {
      return token === latest;
    },
    current() {
      return latest;
    },
  };
}

export function sfxSnapshotMatches(
  snapshot: SfxInputSnapshot,
  current: SfxInputSnapshot,
): boolean {
  return (
    snapshot.description === current.description && snapshot.recipeText === current.recipeText
  );
}

export type SfxAutoPhase = "idle" | "pending" | "running";

export type SfxAutoRenderSessionDeps = {
  getCurrentSnapshot: () => SfxInputSnapshot;
  onPhase: (phase: SfxAutoPhase) => void;
  onOutcome: (attempt: SfxRenderAttempt) => void;
  renderText?: (snapshot: SfxInputSnapshot) => Promise<SfxRenderAttempt>;
  tokens?: SfxAttemptTokens;
  debounceMs?: number;
};

export type SfxAutoRenderSession = {
  schedule(snapshot: SfxInputSnapshot): void;
  /**
   * Cancels this session's pending debounce timer and in-flight automatic attempt
   * without invalidating tokens owned by explicit Generate / Validate operations.
   */
  cancel(): void;
  dispose(): void;
  phase(): SfxAutoPhase;
};

export function createSfxAutoRenderSession(
  deps: SfxAutoRenderSessionDeps,
): SfxAutoRenderSession {
  const tokens = deps.tokens ?? createSfxAttemptTokens();
  const debounceMs = deps.debounceMs ?? SFX_AUTO_RENDER_DEBOUNCE_MS;
  const renderText =
    deps.renderText ?? ((snapshot: SfxInputSnapshot) => renderSfxRecipeText(snapshot));
  let timer: ReturnType<typeof setTimeout> | null = null;
  let phase: SfxAutoPhase = "idle";
  let attemptToken: number | null = null;
  let disposed = false;

  function setPhase(next: SfxAutoPhase): void {
    if (phase === next) return;
    phase = next;
    if (!disposed) deps.onPhase(next);
  }

  function clearTimer(): void {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  }

  async function run(token: number, snapshot: SfxInputSnapshot): Promise<void> {
    if (disposed || attemptToken !== token) return;
    if (!tokens.isCurrent(token)) {
      attemptToken = null;
      setPhase("idle");
      return;
    }
    setPhase("running");
    let attempt: SfxRenderAttempt;
    try {
      attempt = await renderText(snapshot);
    } catch (error) {
      attempt = { status: "failed", snapshot, error };
    }
    if (disposed || attemptToken !== token) return;
    attemptToken = null;
    if (!tokens.isCurrent(token)) {
      setPhase("idle");
      return;
    }
    if (!sfxSnapshotMatches(snapshot, deps.getCurrentSnapshot())) {
      setPhase("idle");
      return;
    }
    setPhase("idle");
    deps.onOutcome(attempt);
  }

  return {
    schedule(snapshot) {
      if (disposed) return;
      clearTimer();
      const token = tokens.begin();
      attemptToken = token;
      setPhase("pending");
      timer = setTimeout(() => {
        timer = null;
        void run(token, snapshot);
      }, debounceMs);
    },
    cancel() {
      clearTimer();
      attemptToken = null;
      setPhase("idle");
    },
    dispose() {
      clearTimer();
      attemptToken = null;
      disposed = true;
      phase = "idle";
    },
    phase() {
      return phase;
    },
  };
}

export type SfxAutoRenderController = {
  /** Current live session, created on demand if none is connected yet. */
  session(): SfxAutoRenderSession;
  /**
   * Mount/setup entry for React effects. Returns a cleanup that disposes only the
   * session created by this setup, so StrictMode's setup→cleanup→setup cycle gets
   * a fresh live session instead of a permanently disposed one.
   */
  connect(): () => void;
};

export function createSfxAutoRenderController(
  deps: SfxAutoRenderSessionDeps,
): SfxAutoRenderController {
  let current: SfxAutoRenderSession | null = null;
  return {
    session() {
      if (!current) current = createSfxAutoRenderSession(deps);
      return current;
    },
    connect() {
      const session = createSfxAutoRenderSession(deps);
      if (current) current.dispose();
      current = session;
      return () => {
        session.dispose();
        if (current === session) current = null;
      };
    },
  };
}
