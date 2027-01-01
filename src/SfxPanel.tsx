import { useEffect, useMemo, useRef, useState } from "react";

import {
  encodeSfxWav,
  playSfxPreview,
  stopSfxPreview,
  type SfxIssue,
  type SfxLayer,
  type SfxRecipe,
  type SfxWaveform as SfxWaveformKind,
} from "./audio/sfx";
import { uiChime } from "./audio/uiChime";
import { useI18n, type Translate, type TranslationKey } from "./i18n";
import { isTauri, saveSfxWav } from "./tauri";
import type { AiProviderSettings } from "./ai/provider";
import {
  buildSfxPrompt,
  formatSfxIssueDetail,
  formatSfxIssueHint,
  isSfxResultCurrent,
  renderSfxRecipeText,
  requestSfxRecipe,
  sfxInputSnapshot,
  sfxPreviewStatus,
  sfxSaveStatus,
  sfxStatusAfterTabChange,
  SfxUiError,
  commitSfxRender,
  type SfxInputSnapshot,
  type SfxRenderAttempt,
  type SuccessfulSfxResult,
} from "./sfxUi";
import {
  reportSfxOutcome,
  runSfxExplicitGenerate,
  runSfxExplicitValidateAndRender,
  sfxAttemptOutcome,
} from "./sfxFeedback";
import type { AppFeedback, AppToast } from "./uiFeedback";
import {
  normalizeSfxQuickPreferences,
  toggleSfxPreference,
  SFX_PREFERENCE_GROUPS,
  SFX_PREFERENCE_TEXT_FIELDS,
  type NormalizedSfxQuickPreferences,
  type SfxPreferenceTextKey,
  type SfxQuickPreferences,
  type SfxQuickPreferenceGroup,
} from "./sfxPreferences";
import {
  SFX_MAX_LAYERS,
  SFX_MIN_LAYERS,
  addSfxLayer,
  canEditSfxForm,
  clearSfxLayerLowpass,
  createSfxAttemptTokens,
  createSfxAutoRenderController,
  editSfxNumberField,
  enableSfxLayerLowpass,
  formatSfxRecipeJson,
  moveSfxLayer,
  removeSfxLayer,
  setSfxLayerKind,
  setSfxLayerNumberField,
  setSfxLayerWaveform,
  setSfxSeed,
  sfxSnapshotMatches,
  type SfxAttemptTokens,
  type SfxAutoPhase,
  type SfxAutoRenderController,
} from "./sfxEditor";
import { SfxWaveform } from "./SfxWaveform";

const SFX_ERROR_KEYS: Record<string, TranslationKey> = {
  E_SFX_INPUT: "sfxErrorInput",
  E_SFX_PROVIDER_FAILED: "sfxErrorProvider",
  E_SFX_PARSE: "sfxErrorParse",
  E_SFX_VERSION: "sfxErrorVersion",
  E_SFX_SHAPE: "sfxErrorShape",
  E_SFX_RANGE: "sfxErrorRange",
  E_SFX_INVARIANT: "sfxErrorInvariant",
  E_SFX_RENDER_UNAVAILABLE: "sfxErrorRenderUnavailable",
  E_SFX_RENDER_FAILED: "sfxErrorRenderFailed",
  E_SFX_PREVIEW_UNAVAILABLE: "sfxErrorPreviewUnavailable",
  E_SFX_EXPORT_UNAVAILABLE: "sfxErrorExportUnavailable",
  E_SFX_EXPORT_EXTENSION: "sfxErrorExportExtension",
  E_SFX_EXPORT_EXISTS: "sfxErrorExportExists",
  E_SFX_EXPORT_FAILED: "sfxErrorExportFailed",
  E_SFX_EXPORT_CLEANUP_FAILED: "sfxErrorExportCleanupFailed",
};

const SFX_WAVEFORMS: readonly SfxWaveformKind[] = ["sine", "triangle", "square", "sawtooth"];

const SFX_WAVEFORM_LABEL_KEYS: Record<SfxWaveformKind, TranslationKey> = {
  sine: "sfxWaveformSine",
  triangle: "sfxWaveformTriangle",
  square: "sfxWaveformSquare",
  sawtooth: "sfxWaveformSawtooth",
};

type Props = {
  provider: AiProviderSettings;
  onOpenSettings: () => void;
  /** App-level toast notification; chime playback is handled beside it. */
  onNotify?: (toast: AppToast) => void;
  disabled?: boolean;
  active?: boolean;
};

type PanelError = { key: TranslationKey; path?: string };

function errorCode(error: unknown): string {
  if (error instanceof SfxUiError) return error.code;
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = error.code;
    if (typeof code === "string") return code;
  }
  return "E_SFX_PROVIDER_FAILED";
}

export function presentSfxIssues(issues: SfxIssue[], t: Translate) {
  return issues.map((issue) => ({
    issue,
    code: t(SFX_ERROR_KEYS[issue.code] ?? "sfxErrorGeneric"),
    path: issue.path || t("sfxIssueRootPath"),
    detail: formatSfxIssueDetail(issue, t),
    hint: formatSfxIssueHint(issue, t),
  }));
}

export function SfxPanel({
  provider,
  onOpenSettings,
  onNotify,
  disabled = false,
  active = true,
}: Props) {
  const { t } = useI18n();
  const desktop = isTauri();
  const [description, setDescription] = useState("");
  const [recipeText, setRecipeText] = useState("");
  const [result, setResult] = useState<SuccessfulSfxResult | null>(null);
  const [validationIssues, setValidationIssues] = useState<SfxIssue[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [resultBlocked, setResultBlocked] = useState(false);
  const [inputChangedSinceBlocked, setInputChangedSinceBlocked] = useState(false);
  const [error, setError] = useState<PanelError | null>(null);
  const [status, setStatus] = useState<TranslationKey | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [preferences, setPreferences] = useState<NormalizedSfxQuickPreferences>(() =>
    normalizeSfxQuickPreferences(),
  );
  // Raw free-text input stays in memory only; the prompt builder normalizes it.
  const [preferenceTexts, setPreferenceTexts] = useState<Record<SfxPreferenceTextKey, string>>({
    styleText: "",
    moodText: "",
    timbreText: "",
    durationText: "",
  });
  const [formRecipe, setFormRecipe] = useState<SfxRecipe | null>(null);
  const [formSourceText, setFormSourceText] = useState<string | null>(null);
  const [fieldDrafts, setFieldDrafts] = useState<Record<string, string>>({});
  const [autoPhase, setAutoPhase] = useState<SfxAutoPhase>("idle");

  const currentInput = sfxInputSnapshot(description, recipeText);
  const currentInputRef = useRef(currentInput);
  currentInputRef.current = currentInput;

  const tokensRef = useRef<SfxAttemptTokens | null>(null);
  if (!tokensRef.current) tokensRef.current = createSfxAttemptTokens();
  const tokens = tokensRef.current;
  const feedback = useMemo<AppFeedback>(
    () => ({
      onToast: onNotify,
      onChime: (kind) => void uiChime.play(kind),
    }),
    [onNotify],
  );
  const feedbackRef = useRef(feedback);
  feedbackRef.current = feedback;

  function applyAttempt(attempt: SfxRenderAttempt) {
    setResult((current) => commitSfxRender(current, attempt));
    if (attempt.status === "rendered") {
      setResultBlocked(false);
      setInputChangedSinceBlocked(false);
      setValidationIssues(null);
      setError(null);
      setStatus("sfxRecipeReady");
    } else if (attempt.status === "invalid") {
      setResultBlocked(true);
      setInputChangedSinceBlocked(false);
      setValidationIssues(attempt.issues);
      setError(null);
      setStatus(null);
    } else {
      setResultBlocked(true);
      setInputChangedSinceBlocked(false);
      setValidationIssues(null);
      setError({ key: SFX_ERROR_KEYS[errorCode(attempt.error)] ?? "sfxErrorRenderFailed" });
      setStatus(null);
    }
  }

  const controllerRef = useRef<SfxAutoRenderController | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = createSfxAutoRenderController({
      tokens,
      getCurrentSnapshot: () => currentInputRef.current,
      onPhase: setAutoPhase,
      onOutcome: (attempt) => {
        applyAttempt(attempt);
        reportSfxOutcome(feedbackRef.current, "render", "auto", sfxAttemptOutcome(attempt));
      },
    });
  }
  const controller = controllerRef.current;
  function session() {
    return controller.session();
  }

  const quickPreferences: SfxQuickPreferences = { ...preferences, ...preferenceTexts };
  const prompt = buildSfxPrompt(description, quickPreferences);
  const providerReady =
    provider.baseUrl.trim() !== "" && provider.model.trim() !== "" && provider.apiKey.trim() !== "";
  const formSynced = canEditSfxForm(recipeText, formSourceText, formRecipe);
  const formEditable = formSynced && !busy && !disabled;
  const hasFieldDrafts = Object.keys(fieldDrafts).length > 0;
  const resultCurrent =
    result !== null &&
    isSfxResultCurrent(
      result.snapshot,
      currentInput,
      busy || autoPhase !== "idle" || hasFieldDrafts,
      resultBlocked,
      inputChangedSinceBlocked,
    );

  useEffect(() => {
    const disconnect = controller.connect();
    return () => {
      disconnect();
      stopSfxPreview();
    };
  }, []);
  useEffect(() => {
    if (!active) {
      stopSfxPreview();
      setStatus((current) => sfxStatusAfterTabChange(current, active));
      session().cancel();
    }
  }, [active]);

  function beginOperation() {
    session().cancel();
    stopSfxPreview();
    setFieldDrafts({});
    setResultBlocked(true);
    setInputChangedSinceBlocked(false);
    setValidationIssues(null);
    setStatus(null);
    setError(null);
    setBusy(true);
  }

  function markInputChanged() {
    if (resultBlocked) setInputChangedSinceBlocked(true);
  }

  function scheduleAutoRender(snapshot: SfxInputSnapshot) {
    setError(null);
    setValidationIssues(null);
    setStatus(null);
    session().schedule(snapshot);
  }

  function commitFormRecipe(next: SfxRecipe, clearDrafts: boolean) {
    const text = formatSfxRecipeJson(next);
    setFormRecipe(next);
    if (text === recipeText) {
      if (clearDrafts) setFieldDrafts({});
      return;
    }
    if (clearDrafts) setFieldDrafts({});
    setFormSourceText(text);
    setRecipeText(text);
    markInputChanged();
    scheduleAutoRender(sfxInputSnapshot(description, text));
  }

  function applyFormEdit(edit: (recipe: SfxRecipe) => SfxRecipe, clearDrafts: boolean) {
    if (!formRecipe || !formEditable) return;
    const next = edit(formRecipe);
    if (next === formRecipe) return;
    commitFormRecipe(next, clearDrafts);
  }

  function onNumberFieldChange(
    key: string,
    apply: (recipe: SfxRecipe, value: number) => SfxRecipe,
    raw: string,
  ) {
    if (!formRecipe || !formEditable) return;
    markInputChanged();
    const edit = editSfxNumberField(formRecipe, recipeText, apply, raw);
    if (edit.status === "invalid-input") {
      session().cancel();
      setFieldDrafts((current) => ({ ...current, [key]: raw }));
      setStatus(null);
      return;
    }
    setFieldDrafts((current) => {
      if (!(key in current)) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
    if (edit.status === "unchanged") {
      // A corrected or re-entered legal value still resumes validation/rendering.
      setFormRecipe(edit.recipe);
      setFormSourceText(edit.text);
      scheduleAutoRender(sfxInputSnapshot(description, edit.text));
      return;
    }
    commitFormRecipe(edit.recipe, false);
  }

  function togglePreference(group: SfxQuickPreferenceGroup, id: string) {
    setPreferences((current) => toggleSfxPreference(current, group, id));
  }

  // Free text never touches selections, description, recipe, result, or rendering.
  function setPreferenceText(field: SfxPreferenceTextKey, text: string) {
    setPreferenceTexts((current) => ({ ...current, [field]: text }));
  }

  async function copyPrompt() {
    setError(null);
    setStatus(null);
    let prepared: Awaited<ReturnType<typeof requestSfxRecipe>>;
    try {
      prepared = await requestSfxRecipe(description, false, provider, undefined, quickPreferences);
    } catch (failure) {
      setError({ key: SFX_ERROR_KEYS[errorCode(failure)] ?? "sfxErrorInput" });
      return;
    }
    if (prepared.mode !== "manual") return;
    try {
      await navigator.clipboard.writeText(prepared.prompt);
      setCopyFailed(false);
      setStatus("sfxPromptCopied");
    } catch {
      setCopyFailed(true);
      setStatus(null);
    }
  }

  async function validateAndRender() {
    if (busy || disabled) return;
    beginOperation();
    const snapshot = sfxInputSnapshot(description, recipeText);
    const token = tokens.begin();
    try {
      const attempt = await runSfxExplicitValidateAndRender({
        feedback,
        prepareChime: () => uiChime.prepare(),
        snapshot,
        render: renderSfxRecipeText,
        isTokenCurrent: () => tokens.isCurrent(token),
        isSnapshotCurrent: (candidate) => sfxSnapshotMatches(candidate, currentInputRef.current),
      });
      if (!attempt) return;
      applyAttempt(attempt);
      if (attempt.status === "rendered") {
        setFormRecipe(attempt.result.recipe);
        setFormSourceText(snapshot.recipeText);
      }
    } finally {
      setBusy(false);
    }
  }

  async function generate() {
    if (!desktop || disabled || busy) return;
    const descriptionSnapshot = description;
    const preferencesSnapshot = quickPreferences;
    beginOperation();
    const token = tokens.begin();
    try {
      const outcome = await runSfxExplicitGenerate({
        feedback,
        prepareChime: () => uiChime.prepare(),
        request: () =>
          requestSfxRecipe(
            descriptionSnapshot,
            true,
            provider,
            undefined,
            preferencesSnapshot,
          ),
        render: renderSfxRecipeText,
        isTokenCurrent: () => tokens.isCurrent(token),
        isSnapshotCurrent: (candidate) => sfxSnapshotMatches(candidate, currentInputRef.current),
        onResponse: (response) => {
          const generatedInput = sfxInputSnapshot(descriptionSnapshot, response);
          setRecipeText(generatedInput.recipeText);
          currentInputRef.current = generatedInput;
          return generatedInput;
        },
      });
      if (outcome.status === "requestFailed") {
        setError({ key: SFX_ERROR_KEYS[errorCode(outcome.error)] ?? "sfxErrorProvider" });
        return;
      }
      if (outcome.status !== "generated") return;
      applyAttempt(outcome.attempt);
      if (outcome.attempt.status === "rendered") {
        setFormRecipe(outcome.attempt.result.recipe);
        setFormSourceText(outcome.snapshot.recipeText);
      }
    } finally {
      setBusy(false);
    }
  }

  async function preview() {
    if (!result || !resultCurrent) return;
    setStatus(sfxPreviewStatus(active, "starting"));
    setError(null);
    try {
      const scheduled = await playSfxPreview(result.render);
      setStatus(sfxPreviewStatus(active, scheduled ? "scheduled" : "cancelled"));
    } catch (failure) {
      setStatus(sfxPreviewStatus(active, "failed"));
      setError({ key: SFX_ERROR_KEYS[errorCode(failure)] ?? "sfxErrorPreviewUnavailable" });
    }
  }

  function stopPreview() {
    stopSfxPreview();
    setStatus("sfxPreviewStopped");
  }

  async function exportWav() {
    if (!result || !resultCurrent || !desktop || busy) return;
    stopSfxPreview();
    setError(null);
    setStatus("sfxSaving");
    setBusy(true);
    try {
      const encoded = encodeSfxWav(result.render);
      const saved = await saveSfxWav(encoded.wav, t("sfxSaveDialogFilter"));
      setStatus(sfxSaveStatus(saved));
      if (saved.status === "error") {
        setError({
          key: SFX_ERROR_KEYS[saved.code] ?? "sfxErrorExportFailed",
          path: saved.path,
        });
      }
    } catch (failure) {
      setStatus(null);
      setError({ key: SFX_ERROR_KEYS[errorCode(failure)] ?? "sfxErrorExportFailed" });
    } finally {
      setBusy(false);
    }
  }

  function onErrorText(value: PanelError): string {
    return value.path && value.key === "sfxErrorExportCleanupFailed"
      ? t(value.key, { path: value.path })
      : t(value.key);
  }

  function numberField(
    labelKey: TranslationKey,
    key: string,
    committed: number,
    apply: (recipe: SfxRecipe, value: number) => SfxRecipe,
  ) {
    const invalid = Object.hasOwn(fieldDrafts, key);
    const value = invalid ? fieldDrafts[key]! : String(committed);
    return (
      <label className="sfx-param-field" key={key}>
        {t(labelKey)}
        <input
          type="text"
          inputMode="decimal"
          value={value}
          disabled={!formEditable}
          aria-invalid={invalid || undefined}
          onChange={(event) => onNumberFieldChange(key, apply, event.target.value)}
        />
        {invalid && (
          <span className="sfx-field-error" role="alert">
            {t("sfxFieldInvalidNumber")}
          </span>
        )}
      </label>
    );
  }

  return (
    <section className="panel sfx-panel">
      <h2>{t("sfxHeading")}</h2>
      <p className="ai-provider-note">{t("sfxDescriptionNote")}</p>
      <label className="sfx-field">
        {t("sfxDescription")}
        <textarea
          rows={3}
          value={description}
          readOnly={busy}
          onChange={(event) => {
            stopSfxPreview();
            session().cancel();
            if (resultBlocked) setInputChangedSinceBlocked(true);
            setDescription(event.target.value);
            setError(null);
            setValidationIssues(null);
            setStatus(null);
            setCopyFailed(false);
          }}
          placeholder={t("sfxDescriptionPlaceholder")}
        />
      </label>
      <p className="muted sfx-count">
        {t("sfxDescriptionCount", { count: description.trim().length })}
      </p>
      <section className="sfx-preferences" aria-labelledby="sfx-preferences-heading">
        <h3 id="sfx-preferences-heading">{t("sfxPreferencesHeading")}</h3>
        <p className="ai-provider-note">{t("sfxPreferencesNote")}</p>
        <div className="sfx-preference-groups">
          {SFX_PREFERENCE_GROUPS.map((group) => {
            const selected = preferences[group.id];
            const selectedSingle = typeof selected === "string" ? selected : "";
            const textField = SFX_PREFERENCE_TEXT_FIELDS[group.id];
            return (
              <fieldset key={group.id}>
                <legend>{t(group.labelKey)}</legend>
                <div className="sfx-preference-options">
                  {group.options.map((option) => {
                    const checked = Array.isArray(selected)
                      ? selected.includes(option.id)
                      : selected === option.id;
                    return (
                      <label key={option.id} className="sfx-checkbox">
                        <input
                          type={group.multiple ? "checkbox" : "radio"}
                          name={`sfx-preference-${group.id}`}
                          value={option.id}
                          checked={checked}
                          onChange={() => togglePreference(group.id, option.id)}
                          onClick={() => {
                            if (!group.multiple && checked) {
                              togglePreference(group.id, option.id);
                            }
                          }}
                        />
                        {t(option.labelKey)}
                      </label>
                    );
                  })}
                </div>
                {!group.multiple && selectedSingle !== "" && (
                  <button
                    type="button"
                    className="sfx-preference-clear"
                    onClick={() => togglePreference(group.id, selectedSingle)}
                  >
                    {t("sfxPreferenceClear")}
                  </button>
                )}
                {textField && (
                  <label className="sfx-preference-text">
                    {t(textField.labelKey)}
                    <input
                      type="text"
                      maxLength={200}
                      value={preferenceTexts[textField.field]}
                      placeholder={t(textField.placeholderKey)}
                      aria-label={t(textField.ariaLabelKey)}
                      onChange={(event) => setPreferenceText(textField.field, event.target.value)}
                    />
                  </label>
                )}
              </fieldset>
            );
          })}
        </div>
      </section>
      {desktop && (
        <div className="ai-actions">
          <button
            type="button"
            className="ai-primary"
            onClick={() => void generate()}
            disabled={busy || disabled || !providerReady}
          >
            {busy ? t("sfxGenerating") : t("sfxGenerate")}
          </button>
        </div>
      )}
      {desktop && !providerReady && (
        <div className="ai-actions ai-callout">
          <p className="ai-provider-note">{t("configureProvider")}</p>
          <button type="button" onClick={onOpenSettings} disabled={disabled}>
            {t("openSettings")}
          </button>
        </div>
      )}
      {!desktop && <p className="notice">{t("sfxManualNote")}</p>}
      <div className="sfx-result">
        {result && !resultCurrent && (
          <p className="notice" role="status">{t("sfxPreviousResult")}</p>
        )}
        {result && (
          <p className={resultCurrent ? "sfx-ready" : "status"}>
            {t("sfxRecipeSummary", {
              duration: result.render.duration_ms,
            })}
          </p>
        )}
        <SfxWaveform render={result?.render ?? null} stale={result !== null && !resultCurrent} />
        <div className="ai-actions">
          <button
            type="button"
            className="ai-primary"
            onClick={() => void preview()}
            disabled={!resultCurrent || busy}
          >
            {t("sfxPreview")}
          </button>
          <button type="button" onClick={stopPreview} disabled={!resultCurrent || busy}>
            {t("sfxStopPreview")}
          </button>
          <button
            type="button"
            onClick={() => void exportWav()}
            disabled={!resultCurrent || !desktop || busy || disabled}
            title={!desktop ? t("sfxErrorExportUnavailable") : undefined}
          >
            {t("sfxExportWav")}
          </button>
        </div>
        {!desktop && <p className="error" role="status">{t("sfxErrorExportUnavailable")}</p>}
        {autoPhase !== "idle" && (
          <p className="status" role="status">
            {t("sfxAutoValidating")}
          </p>
        )}
        {status && <p className="status" role="status">{t(status)}</p>}
        {error && <p className="error" role="alert">{onErrorText(error)}</p>}
        {validationIssues && (
          <ul className="issues" role="alert" aria-live="assertive">
            {presentSfxIssues(validationIssues, t).map(({ issue, code, path, detail, hint }, index) => (
              <li key={`${issue.path}:${issue.code}:${index}`}>
                <strong>{code}</strong>
                <p className="path">
                  {t("sfxIssuePath")}: {path}
                </p>
                <p className="hint">
                  {t("sfxIssueHintLabel")} {detail}
                </p>
                {hint && <p className="hint">{hint}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
      <label className="sfx-field">
        {t("sfxRecipe")}
        <textarea
          rows={10}
          value={recipeText}
          readOnly={busy}
          onChange={(event) => {
            stopSfxPreview();
            session().cancel();
            setFieldDrafts({});
            if (resultBlocked) setInputChangedSinceBlocked(true);
            setRecipeText(event.target.value);
            setError(null);
            setValidationIssues(null);
            setStatus(null);
          }}
          placeholder={t("sfxRecipePlaceholder")}
          spellCheck={false}
        />
      </label>
      <div className="ai-actions">
        <button type="button" onClick={() => void validateAndRender()} disabled={busy || disabled}>
          {busy ? t("sfxRendering") : t("sfxValidateRender")}
        </button>
      </div>
      <section className="sfx-parameters" aria-labelledby="sfx-parameters-heading">
        <h3 id="sfx-parameters-heading">{t("sfxParametersHeading")}</h3>
        {!formSynced && <p className="muted sfx-parameters-locked">{t("sfxParametersDisabled")}</p>}
        {formRecipe && (
          <>
            {numberField("sfxFieldSeed", "seed", formRecipe.seed, (recipe, value) =>
              setSfxSeed(recipe, value),
            )}
            <fieldset className="sfx-layers">
              <legend>{t("sfxFieldLayers")}</legend>
              <div className="ai-actions">
                <button
                  type="button"
                  onClick={() => applyFormEdit((recipe) => addSfxLayer(recipe, "tone"), true)}
                  disabled={!formEditable || formRecipe.layers.length >= SFX_MAX_LAYERS}
                >
                  {t("sfxAddToneLayer")}
                </button>
                <button
                  type="button"
                  onClick={() => applyFormEdit((recipe) => addSfxLayer(recipe, "noise"), true)}
                  disabled={!formEditable || formRecipe.layers.length >= SFX_MAX_LAYERS}
                >
                  {t("sfxAddNoiseLayer")}
                </button>
              </div>
              {formRecipe.layers.map((layer, index) => {
                const prefix = `layer:${index}:`;
                const canMoveUp = index > 0;
                const canMoveDown = index < formRecipe.layers.length - 1;
                const lowpass = layer.lowpass_hz;
                return (
                  <fieldset className="sfx-layer" key={index}>
                    <legend>{t("sfxFieldLayer", { n: index + 1 })}</legend>
                    <div className="sfx-layer-grid">
                      <label className="sfx-param-field">
                        {t("sfxFieldKind")}
                        <select
                          value={layer.kind}
                          disabled={!formEditable}
                          onChange={(event) =>
                            applyFormEdit(
                              (recipe) =>
                                setSfxLayerKind(recipe, index, event.target.value as SfxLayer["kind"]),
                              true,
                            )
                          }
                        >
                          <option value="tone">{t("sfxKindTone")}</option>
                          <option value="noise">{t("sfxKindNoise")}</option>
                        </select>
                      </label>
                      {layer.kind === "tone" && (
                        <label className="sfx-param-field">
                          {t("sfxFieldWaveform")}
                          <select
                            value={layer.waveform}
                            disabled={!formEditable}
                            onChange={(event) =>
                              applyFormEdit(
                                (recipe) =>
                                  setSfxLayerWaveform(
                                    recipe,
                                    index,
                                    event.target.value as SfxWaveformKind,
                                  ),
                                false,
                              )
                            }
                          >
                            {SFX_WAVEFORMS.map((waveform) => (
                              <option key={waveform} value={waveform}>
                                {t(SFX_WAVEFORM_LABEL_KEYS[waveform])}
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      {numberField(
                        "sfxFieldStartMs",
                        `${prefix}start_ms`,
                        layer.start_ms,
                        (recipe, value) => setSfxLayerNumberField(recipe, index, "start_ms", value),
                      )}
                      {numberField(
                        "sfxFieldDurationMs",
                        `${prefix}duration_ms`,
                        layer.duration_ms,
                        (recipe, value) =>
                          setSfxLayerNumberField(recipe, index, "duration_ms", value),
                      )}
                      {numberField("sfxFieldGain", `${prefix}gain`, layer.gain, (recipe, value) =>
                        setSfxLayerNumberField(recipe, index, "gain", value),
                      )}
                      {numberField(
                        "sfxFieldAttackMs",
                        `${prefix}attack_ms`,
                        layer.attack_ms,
                        (recipe, value) =>
                          setSfxLayerNumberField(recipe, index, "attack_ms", value),
                      )}
                      {numberField(
                        "sfxFieldReleaseMs",
                        `${prefix}release_ms`,
                        layer.release_ms,
                        (recipe, value) =>
                          setSfxLayerNumberField(recipe, index, "release_ms", value),
                      )}
                      <label className="sfx-checkbox sfx-lowpass-toggle">
                        <input
                          type="checkbox"
                          checked={lowpass !== undefined}
                          disabled={!formEditable}
                          onChange={(event) => {
                            const checked = event.target.checked;
                            applyFormEdit(
                              (recipe) =>
                                checked
                                  ? enableSfxLayerLowpass(recipe, index)
                                  : clearSfxLayerLowpass(recipe, index),
                              true,
                            );
                          }}
                        />
                        {t(
                          lowpass !== undefined
                            ? "sfxFieldLowpassClear"
                            : "sfxFieldLowpassEnable",
                        )}
                      </label>
                      {lowpass !== undefined &&
                        numberField(
                          "sfxFieldLowpassHz",
                          `${prefix}lowpass_hz`,
                          lowpass,
                          (recipe, value) =>
                            setSfxLayerNumberField(recipe, index, "lowpass_hz", value),
                        )}
                      {layer.kind === "tone" &&
                        numberField(
                          "sfxFieldFrequencyStartHz",
                          `${prefix}frequency_start_hz`,
                          layer.frequency_start_hz,
                          (recipe, value) =>
                            setSfxLayerNumberField(recipe, index, "frequency_start_hz", value),
                        )}
                      {layer.kind === "tone" &&
                        numberField(
                          "sfxFieldFrequencyEndHz",
                          `${prefix}frequency_end_hz`,
                          layer.frequency_end_hz,
                          (recipe, value) =>
                            setSfxLayerNumberField(recipe, index, "frequency_end_hz", value),
                        )}
                    </div>
                    <div className="ai-actions">
                      <button
                        type="button"
                        onClick={() => applyFormEdit((recipe) => moveSfxLayer(recipe, index, -1), true)}
                        disabled={!formEditable || !canMoveUp}
                      >
                        {t("sfxMoveLayerUp")}
                      </button>
                      <button
                        type="button"
                        onClick={() => applyFormEdit((recipe) => moveSfxLayer(recipe, index, 1), true)}
                        disabled={!formEditable || !canMoveDown}
                      >
                        {t("sfxMoveLayerDown")}
                      </button>
                      <button
                        type="button"
                        onClick={() => applyFormEdit((recipe) => removeSfxLayer(recipe, index), true)}
                        disabled={!formEditable || formRecipe.layers.length <= SFX_MIN_LAYERS}
                      >
                        {t("sfxRemoveLayer")}
                      </button>
                    </div>
                  </fieldset>
                );
              })}
            </fieldset>
          </>
        )}
      </section>
      <details className="ai-preview-details" open={copyFailed}>
        <summary>{t("sfxPromptPreview")}</summary>
        <pre className="ai-preview">{prompt}</pre>
        <div className="ai-actions">
          <button type="button" onClick={() => void copyPrompt()} disabled={busy || disabled}>
            {t("sfxCopyPrompt")}
          </button>
        </div>
        {copyFailed && (
          <p className="notice" role="status">
            {t("sfxCopyFailed")}
          </p>
        )}
      </details>
    </section>
  );
}
