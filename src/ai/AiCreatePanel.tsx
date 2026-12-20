import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { useEffect, useMemo, useRef, useState } from "react";

import { formatMessage, useI18n, type UiMessage } from "../i18n";
import { parseProject } from "../project";
import {
  isTauri,
  listSoundSources,
  validateJson,
  type SoundSourceSummary,
} from "../tauri";
import { parseAiProject } from "./parse";
import { DEFAULT_BRIEF, buildPrompt, type AiBrief } from "./prompt";
import { requestAiProject, type AiProviderSettings } from "./provider";
import { retainSelectedSourceIds, selectableSoundSources } from "./sourceCatalog";

type Props = {
  provider: AiProviderSettings;
  onOpenSettings: () => void;
  /** Called only after the pasted JSON passed the available checks. */
  onLoad: (json: string) => void;
  /** True while WAV export runs; loading would race the export's status/manifest. */
  disabled?: boolean;
  /** True while the AI Create tab is visible; refreshes selectable sources. */
  active?: boolean;
};

export function AiCreatePanel({
  provider,
  onOpenSettings,
  onLoad,
  disabled = false,
  active = true,
}: Props) {
  const { t } = useI18n();
  const [brief, setBrief] = useState<AiBrief>(DEFAULT_BRIEF);
  const [paste, setPaste] = useState("");
  const [error, setError] = useState<UiMessage | null>(null);
  const [message, setMessage] = useState<UiMessage | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [sources, setSources] = useState<SoundSourceSummary[]>([]);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourcesLoaded, setSourcesLoaded] = useState(false);
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>([]);
  const fallbackRef = useRef<HTMLTextAreaElement>(null);
  const chosenSources = useMemo(
    () => sources.filter((source) => selectedSourceIds.includes(source.id)),
    [sources, selectedSourceIds],
  );
  const prompt = useMemo(() => buildPrompt(brief, chosenSources), [brief, chosenSources]);
  const desktop = isTauri();
  const providerReady =
    provider.baseUrl.trim() !== "" && provider.model.trim() !== "" && provider.apiKey.trim() !== "";

  useEffect(() => {
    if (!copyFailed) return;
    fallbackRef.current?.focus();
    fallbackRef.current?.select();
  }, [copyFailed]);

  useEffect(() => {
    if (!desktop || !active) return;
    let cancelled = false;
    setSourcesLoading(true);
    listSoundSources()
      .then((list) => {
        if (cancelled) return;
        const available = selectableSoundSources(list.sources);
        setSources(available);
        setSelectedSourceIds((previous) => retainSelectedSourceIds(previous, available));
        setSourcesLoading(false);
        setSourcesLoaded(true);
      })
      .catch(() => {
        if (cancelled) return;
        setSources([]);
        setSelectedSourceIds([]);
        setSourcesLoading(false);
        setSourcesLoaded(true);
      });
    return () => {
      cancelled = true;
      setSourcesLoading(false);
      setSourcesLoaded(false);
    };
  }, [desktop, active]);

  function update<K extends keyof AiBrief>(key: K, value: AiBrief[K]) {
    setBrief((previous) => ({ ...previous, [key]: value }));
  }

  function toggleSource(id: string, checked: boolean) {
    setSelectedSourceIds((previous) => {
      if (checked) return previous.includes(id) ? previous : [...previous, id];
      return previous.filter((item) => item !== id);
    });
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopyFailed(false);
      setError(null);
      setMessage({ key: "promptCopied" });
    } catch {
      setCopyFailed(true);
      setError(null);
      setMessage({ key: "clipboardUnavailable" });
    }
  }

  async function loadFromText(text: string) {
    const parsed = parseAiProject(text);
    if (!parsed.ok) {
      setError({ raw: parsed.error });
      setMessage(null);
      return;
    }
    const json = JSON.stringify(parsed.value, null, 2);

    if (desktop) {
      try {
        const report = await validateJson(json);
        if (report.errors.length > 0) {
          setError({
            raw: report.errors
              .map((issue) => `${issue.code} ${issue.path || "/"} — ${issue.message}`)
              .join("\n"),
          });
          setMessage(null);
          return;
        }
        setError(null);
        onLoad(json);
        setMessage(
          report.warnings.length > 0
            ? { key: "aiProjectLoadedWithWarnings", params: { warnings: report.warnings.length } }
            : { key: "statusAiProjectLoaded" },
        );
      } catch (failure) {
        setError({ key: "validationFailed", params: { error: String(failure) } });
        setMessage(null);
      }
      return;
    }

    const view = parseProject(json);
    if (!view.project) {
      setError({ key: "couldNotReadProject", params: { error: view.error ?? "" } });
      setMessage(null);
      return;
    }
    if (view.project.schema_version !== "1.0" || view.project.ppq !== 480) {
      setError({ key: "unsupportedProject" });
      setMessage(null);
      return;
    }
    setError(null);
    onLoad(json);
    setMessage({ key: "aiProjectLoadedBrowser" });
  }

  async function generate() {
    setGenerating(true);
    setError(null);
    setMessage({ key: "requestingProvider" });
    try {
      const text = await requestAiProject(provider, prompt, (url, init) => tauriFetch(url, init));
      setPaste(text);
      await loadFromText(text);
    } catch (failure) {
      setError({ raw: failure instanceof Error ? failure.message : String(failure) });
      setMessage(null);
    } finally {
      setGenerating(false);
    }
  }

  return (
    <section className="panel ai-create">
      <h2>{t("aiCreateHeading")}</h2>
      <div className="ai-form">
        <label>
          {t("fieldScene")}
          <input
            value={brief.scene}
            onChange={(event) => update("scene", event.target.value)}
            placeholder={t("placeholderScene")}
          />
        </label>
        <label>
          {t("fieldStyle")}
          <input
            value={brief.style}
            onChange={(event) => update("style", event.target.value)}
            placeholder={t("placeholderStyle")}
          />
        </label>
        <label>
          {t("fieldMood")}
          <input
            value={brief.mood}
            onChange={(event) => update("mood", event.target.value)}
            placeholder={t("placeholderMood")}
          />
        </label>
        <label>
          {t("fieldBars")}
          <input
            type="number"
            min={1}
            max={64}
            value={Number.isNaN(brief.bars) ? "" : brief.bars}
            onChange={(event) =>
              update(
                "bars",
                event.target.value === "" ? Number.NaN : Number(event.target.value),
              )
            }
          />
        </label>
        <label>
          {t("fieldTempo")}
          <input
            type="number"
            min={20}
            max={400}
            value={Number.isNaN(brief.tempo) ? "" : brief.tempo}
            onChange={(event) =>
              update(
                "tempo",
                event.target.value === "" ? Number.NaN : Number(event.target.value),
              )
            }
          />
        </label>
        <label>
          {t("fieldInstruments")}
          <input
            value={brief.instruments}
            onChange={(event) => update("instruments", event.target.value)}
            placeholder={t("placeholderInstruments")}
          />
        </label>
        <label className="ai-checkbox">
          <input
            type="checkbox"
            checked={brief.loop}
            onChange={(event) => update("loop", event.target.checked)}
          />
          {t("fieldLoop")}
        </label>
        <label className="ai-wide">
          {t("fieldDescription")}
          <textarea
            value={brief.description}
            onChange={(event) => update("description", event.target.value)}
            placeholder={t("placeholderDescription")}
          />
        </label>
      </div>

      {desktop && (
        <fieldset className="ai-sources">
          <legend>{t("preferredSoundSources")}</legend>
          <p className="ai-provider-note">{t("preferredSoundSourcesNote")}</p>
          {sourcesLoading || !sourcesLoaded ? (
            <p className="ai-provider-note">{t("soundSourcesLoading")}</p>
          ) : sources.length === 0 ? (
            <p className="ai-provider-note">{t("noOptionalSoundSources")}</p>
          ) : (
            sources.map((source) => (
              <label key={source.id} className="ai-checkbox">
                <input
                  type="checkbox"
                  checked={selectedSourceIds.includes(source.id)}
                  onChange={(event) => toggleSource(source.id, event.target.checked)}
                />
                {source.name || source.id}
                {source.tags.length > 0 && (
                  <span className="ai-source-tags">{source.tags.join(", ")}</span>
                )}
              </label>
            ))
          )}
        </fieldset>
      )}

      <div className="ai-actions">
        <button onClick={() => void copyPrompt()}>{t("copyPrompt")}</button>
        {desktop && (
          <button
            onClick={() => void generate()}
            disabled={disabled || generating || !providerReady}
          >
            {t("generateWithProvider")}
          </button>
        )}
      </div>
      {!providerReady && (
        <div className="ai-actions ai-callout">
          <p className="ai-provider-note">{t("configureProvider")}</p>
          <button type="button" onClick={onOpenSettings}>
            {t("openSettings")}
          </button>
        </div>
      )}
      {copyFailed && (
        <textarea
          ref={fallbackRef}
          className="ai-preview"
          readOnly
          rows={10}
          value={prompt}
          aria-label={t("promptFallbackLabel")}
        />
      )}

      <div className="ai-paste">
        <label>
          {t("pasteAiJson")}
          <textarea
            rows={8}
            value={paste}
            onChange={(event) => setPaste(event.target.value)}
            placeholder={t("placeholderPaste")}
          />
        </label>
        <div className="ai-actions">
          <button onClick={() => void loadFromText(paste)} disabled={disabled || !paste.trim()}>
            {t("loadAiProject")}
          </button>
        </div>
      </div>
      {message && <p className="status">{formatMessage(t, message)}</p>}
      {error && <p className="error ai-error">{formatMessage(t, error)}</p>}

      <details className="ai-preview-details">
        <summary>{t("promptPreview")}</summary>
        <textarea className="ai-preview" readOnly rows={14} value={prompt} />
      </details>
    </section>
  );
}
