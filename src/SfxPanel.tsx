import { useEffect, useState } from "react";

import { encodeSfxWav, playSfxPreview, stopSfxPreview, type SfxIssue } from "./audio/sfx";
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
  type SuccessfulSfxResult,
} from "./sfxUi";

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

type Props = {
  provider: AiProviderSettings;
  onOpenSettings: () => void;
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

export function SfxPanel({ provider, onOpenSettings, disabled = false, active = true }: Props) {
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
  const prompt = buildSfxPrompt(description);
  const providerReady =
    provider.baseUrl.trim() !== "" && provider.model.trim() !== "" && provider.apiKey.trim() !== "";
  const resultCurrent =
    result !== null &&
    isSfxResultCurrent(
      result.snapshot,
      sfxInputSnapshot(description, recipeText),
      busy,
      resultBlocked,
      inputChangedSinceBlocked,
    );

  useEffect(() => {
    if (!active) {
      stopSfxPreview();
      setStatus((current) => sfxStatusAfterTabChange(current, active));
    }
  }, [active]);
  useEffect(() => () => stopSfxPreview(), []);

  function beginOperation() {
    stopSfxPreview();
    setResultBlocked(true);
    setInputChangedSinceBlocked(false);
    setValidationIssues(null);
    setStatus(null);
    setError(null);
    setBusy(true);
  }

  async function copyPrompt() {
    setError(null);
    setStatus(null);
    let prepared: Awaited<ReturnType<typeof requestSfxRecipe>>;
    try {
      prepared = await requestSfxRecipe(description, false, provider);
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

  async function renderRecipeText(snapshot: SfxInputSnapshot) {
    const attempt = await renderSfxRecipeText(snapshot);
    setResult((current) => commitSfxRender(current, attempt));
    if (attempt.status === "invalid") {
      setValidationIssues(attempt.issues);
      return;
    }
    if (attempt.status === "failed") throw attempt.error;
    setResultBlocked(false);
    setInputChangedSinceBlocked(false);
    setValidationIssues(null);
    setStatus("sfxRecipeReady");
  }

  async function validateAndRender() {
    if (busy || disabled) return;
    beginOperation();
    try {
      await renderRecipeText(sfxInputSnapshot(description, recipeText));
    } catch (failure) {
      setError({ key: SFX_ERROR_KEYS[errorCode(failure)] ?? "sfxErrorRenderFailed" });
    } finally {
      setBusy(false);
    }
  }

  async function generate() {
    if (!desktop || disabled || busy) return;
    const descriptionSnapshot = description;
    beginOperation();
    try {
      const generated = await requestSfxRecipe(descriptionSnapshot, true, provider);
      if (generated.mode === "generated") {
        const generatedInput = sfxInputSnapshot(descriptionSnapshot, generated.response);
        setRecipeText(generatedInput.recipeText);
        await renderRecipeText(generatedInput);
      }
    } catch (failure) {
      setError({ key: SFX_ERROR_KEYS[errorCode(failure)] ?? "sfxErrorProvider" });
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
      <div className="ai-actions">
        <button type="button" onClick={() => void copyPrompt()} disabled={busy || disabled}>
          {t("sfxCopyPrompt")}
        </button>
        {desktop && (
          <button
            type="button"
            className="ai-primary"
            onClick={() => void generate()}
            disabled={busy || disabled || !providerReady}
          >
            {busy ? t("sfxGenerating") : t("sfxGenerate")}
          </button>
        )}
      </div>
      {desktop && !providerReady && (
        <div className="ai-actions ai-callout">
          <p className="ai-provider-note">{t("configureProvider")}</p>
          <button type="button" onClick={onOpenSettings} disabled={disabled}>
            {t("openSettings")}
          </button>
        </div>
      )}
      {!desktop && <p className="notice">{t("sfxManualNote")}</p>}
      <label className="sfx-field">
        {t("sfxRecipe")}
        <textarea
          rows={10}
          value={recipeText}
          readOnly={busy}
          onChange={(event) => {
            stopSfxPreview();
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
      {copyFailed && (
        <p className="notice" role="status">
          {t("sfxCopyFailed")}
        </p>
      )}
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
      {status && <p className="status" role="status">{t(status)}</p>}
      {result && !resultCurrent && (
        <p className="notice" role="status">{t("sfxPreviousResult")}</p>
      )}
      {result && (
        <p className={resultCurrent ? "sfx-ready" : "status"}>
          {t("sfxRecipeSummary", {
            layers: result.recipe.layers.length,
            duration: result.render.duration_ms,
          })}
        </p>
      )}
      <div className="ai-actions">
        <button type="button" onClick={() => void preview()} disabled={!resultCurrent || busy}>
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
      <details className="ai-preview-details" open={copyFailed}>
        <summary>{t("sfxPromptPreview")}</summary>
        <pre className="ai-preview">{prompt}</pre>
      </details>
    </section>
  );
}
