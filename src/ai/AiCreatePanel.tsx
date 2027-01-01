import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { useEffect, useMemo, useRef, useState } from "react";

import { uiChime } from "../audio/uiChime";
import { formatMessage, useI18n, type TranslationKey, type UiMessage } from "../i18n";
import {
  isTauri,
  listSoundSources,
  validateJson,
} from "../tauri";
import type { AppFeedback, AppToast } from "../uiFeedback";
import { startAiCreateGeneration, startAiLoad, type AiLoadDeps } from "./aiCreateFlow";
import {
  DEFAULT_BRIEF,
  barsFromDuration,
  buildPrompt,
  durationSecondsFromBars,
  durationSecondsFromPart,
  isLargePrompt,
  type AiBrief,
  type DurationPart,
} from "./prompt";
import {
  AI_CREATE_PREFERENCE_GROUPS,
  EMPTY_AI_CREATE_PREFERENCES,
  type AiCreatePreferenceGroup,
  type AiCreatePreferences,
} from "./preferences";
import { requestAiProject, type AiProviderSettings } from "./provider";
import { selectableSoundSources } from "./sourceCatalog";
import {
  createSoundSourceRefreshSequence,
  emptySoundSourceSnapshot,
  requestSoundSourceRefresh,
  updateSoundSourceSnapshotFromRefresh,
  type SoundSourceSnapshot,
} from "./sourceRefresh";

type Props = {
  provider: AiProviderSettings;
  onOpenSettings: () => void;
  /** Called only after the text passed the available checks; false or a throw means load failed. */
  onLoad: (json: string) => boolean | void;
  /** App-level toast notification; chime playback is handled beside it. */
  onNotify?: (toast: AppToast) => void;
  /** True while WAV export runs; loading would race the export's status/manifest. */
  disabled?: boolean;
  /** True while the AI Create tab is visible; refreshes selectable sources. */
  active?: boolean;
};

const PREFERENCE_FREE_TEXT: Record<
  AiCreatePreferenceGroup,
  { briefKey: "instruments" | "style" | "mood" | "timbres"; labelKey: TranslationKey; placeholderKey: TranslationKey }
> = {
  instruments: {
    briefKey: "instruments",
    labelKey: "fieldInstruments",
    placeholderKey: "placeholderInstruments",
  },
  styles: { briefKey: "style", labelKey: "fieldStyle", placeholderKey: "placeholderStyle" },
  moods: { briefKey: "mood", labelKey: "fieldMood", placeholderKey: "placeholderMood" },
  timbres: { briefKey: "timbres", labelKey: "fieldTimbres", placeholderKey: "placeholderTimbres" },
};

export function AiCreatePanel({
  provider,
  onOpenSettings,
  onLoad,
  onNotify,
  disabled = false,
  active = true,
}: Props) {
  const { t } = useI18n();
  const [brief, setBrief] = useState<AiBrief>(DEFAULT_BRIEF);
  const [durationMode, setDurationMode] = useState(false);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [preferences, setPreferences] = useState<AiCreatePreferences>(
    () => EMPTY_AI_CREATE_PREFERENCES,
  );
  const [result, setResult] = useState("");
  const [lastLoadedContent, setLastLoadedContent] = useState<string | null>(null);
  const [error, setError] = useState<UiMessage | null>(null);
  const [message, setMessage] = useState<UiMessage | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [generationStatus, setGenerationStatus] = useState<
    "idle" | "loaded" | "autoLoadFailed"
  >("idle");
  const [sourceSnapshot, setSourceSnapshot] = useState<SoundSourceSnapshot>(
    emptySoundSourceSnapshot,
  );
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourcesLoaded, setSourcesLoaded] = useState(false);
  const [sendAllSources, setSendAllSources] = useState(false);
  const sources = sourceSnapshot.sources;
  const selectedSourceIds = sourceSnapshot.selectedSourceIds;
  const sourceRefreshSequence = useRef(createSoundSourceRefreshSequence());
  const chosenSources = useMemo(
    () => sources.filter((source) => selectedSourceIds.includes(source.id)),
    [sources, selectedSourceIds],
  );
  const desktop = isTauri();
  const usableAvailableSources = useMemo(
    () => selectableSoundSources(sources).filter((source) => source.presets.length > 0),
    [sources],
  );
  const allSourcesAvailable =
    desktop && !sourcesLoading && sourcesLoaded && usableAvailableSources.length > 0;
  const allSourcesActive =
    desktop && sendAllSources && usableAvailableSources.length > 0;
  const prompt = useMemo(
    () =>
      buildPrompt(brief, chosenSources, {
        preferences,
        availableSources: desktop ? sources : [],
        allSources: desktop && sendAllSources,
      }),
    [brief, chosenSources, desktop, preferences, sendAllSources, sources],
  );
  const providerReady =
    provider.baseUrl.trim() !== "" && provider.model.trim() !== "" && provider.apiKey.trim() !== "";
  const loadHighlighted =
    !generating && result.trim() !== "" && result !== lastLoadedContent && !disabled;
  const feedback = useMemo<AppFeedback>(
    () => ({
      onToast: onNotify,
      onChime: (kind) => void uiChime.play(kind),
    }),
    [onNotify],
  );

  function loadDeps(): AiLoadDeps {
    return {
      desktop,
      validateJson,
      onLoad,
      feedback,
      prepareChime: () => uiChime.prepare(),
    };
  }

  useEffect(() => {
    const refresh = requestSoundSourceRefresh(desktop, active, listSoundSources);
    if (!refresh) return;
    const requestId = sourceRefreshSequence.current.begin();
    setSourcesLoading(true);
    void updateSoundSourceSnapshotFromRefresh(
      refresh,
      requestId,
      sourceRefreshSequence.current,
      setSourceSnapshot,
    ).then((result) => {
      if (result === "stale") return;
      setSourcesLoading(false);
      setSourcesLoaded(true);
    });
    return () => {
      sourceRefreshSequence.current.invalidate(requestId);
      setSourcesLoading(false);
      setSourcesLoaded(false);
    };
  }, [desktop, active]);

  function update<K extends keyof AiBrief>(key: K, value: AiBrief[K]) {
    setBrief((previous) => ({ ...previous, [key]: value }));
  }

  function toggleDurationMode(checked: boolean) {
    setDurationMode(checked);
    if (!checked) return;
    const seconds = durationSecondsFromBars(brief.bars, brief.tempo);
    setDurationSeconds(seconds);
    setBrief((previous) => ({
      ...previous,
      bars: barsFromDuration(seconds, previous.tempo),
    }));
  }

  function updateTempo(value: number) {
    if (!durationMode) {
      update("tempo", value);
      return;
    }
    setBrief((previous) => ({
      ...previous,
      tempo: value,
      bars: barsFromDuration(durationSeconds, value),
    }));
  }

  function updateDuration(part: DurationPart, value: string) {
    const seconds = durationSecondsFromPart(durationSeconds, part, value);
    setDurationSeconds(seconds);
    setBrief((previous) => ({
      ...previous,
      bars: barsFromDuration(seconds, previous.tempo),
    }));
  }

  function toggleSource(id: string, checked: boolean) {
    setSourceSnapshot((previous) => ({
      ...previous,
      selectedSourceIds: checked
        ? previous.selectedSourceIds.includes(id)
          ? previous.selectedSourceIds
          : [...previous.selectedSourceIds, id]
        : previous.selectedSourceIds.filter((item) => item !== id),
    }));
  }

  function togglePreference(group: AiCreatePreferenceGroup, id: string, checked: boolean) {
    setPreferences((previous) => ({
      ...previous,
      [group]: checked
        ? previous[group].includes(id)
          ? previous[group]
          : [...previous[group], id]
        : previous[group].filter((value) => value !== id),
    }));
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopyFailed(false);
      setMessage({ key: "promptCopied" });
    } catch {
      setCopyFailed(true);
      setMessage({ key: "clipboardUnavailable" });
    }
  }

  async function copyResultJson() {
    try {
      await navigator.clipboard.writeText(result);
      setMessage({ key: "jsonCopied" });
    } catch {
      setMessage({ key: "jsonCopyFailed" });
    }
  }

  async function loadFromText(text: string) {
    const outcome = await startAiLoad(text, "toastAiProjectLoaded", loadDeps());
    if (outcome.ok) {
      setError(null);
      setLastLoadedContent(text);
      setGenerationStatus("idle");
      setMessage(outcome.message);
    } else {
      setError(outcome.error);
      setMessage(null);
    }
  }

  async function generate() {
    setGenerating(true);
    setGenerationStatus("idle");
    setError(null);
    setMessage(null);
    setResult("");
    try {
      const outcome = await startAiCreateGeneration({
        request: (onText) =>
          requestAiProject(provider, prompt, (url, init) => tauriFetch(url, init), onText),
        onText: (text) => setResult(text),
        prepareChime: () => uiChime.prepare(),
        load: loadDeps(),
      });
      setResult(outcome.text);
      if (outcome.outcome === "loaded") {
        setError(null);
        setMessage(outcome.message);
        setLastLoadedContent(outcome.text);
        setGenerationStatus("loaded");
      } else if (outcome.outcome === "autoLoadFailed") {
        setError(outcome.error);
        setMessage(null);
        setGenerationStatus("autoLoadFailed");
      } else {
        setError(outcome.error);
        setMessage(null);
        setGenerationStatus("idle");
      }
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
        <div className="ai-duration-field">
          <span className="ai-duration-label">{t("fieldBars")}</span>
          <div className="ai-duration-row">
            {durationMode ? (
              <>
                <label className="ai-duration-part">
                  <input
                    type="number"
                    aria-label={t("fieldMinutes")}
                    min={0}
                    max={99}
                    step={1}
                    value={Math.floor(durationSeconds / 60)}
                    onChange={(event) => updateDuration("minutes", event.target.value)}
                  />
                  <span className="ai-duration-unit">{t("durationMinuteUnit")}</span>
                </label>
                <label className="ai-duration-part">
                  <input
                    type="number"
                    aria-label={t("fieldSeconds")}
                    min={0}
                    max={59}
                    step={1}
                    value={durationSeconds % 60}
                    onChange={(event) => updateDuration("seconds", event.target.value)}
                  />
                  <span className="ai-duration-unit">{t("durationSecondUnit")}</span>
                </label>
                <span className="ai-duration-result">
                  {t("durationBarsResult", { bars: brief.bars })}
                </span>
              </>
            ) : (
              <input
                type="number"
                className="ai-duration-number"
                aria-label={t("fieldBars")}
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
            )}
            <label className="ai-checkbox ai-duration-toggle">
              <input
                type="checkbox"
                checked={durationMode}
                onChange={(event) => toggleDurationMode(event.target.checked)}
              />
              {t("specifyByDuration")}
            </label>
          </div>
        </div>
        <div className="ai-tempo-field">
          <label htmlFor="ai-tempo-input" className="ai-duration-label">
            {t("fieldTempo")}
          </label>
          <div className="ai-tempo-row">
            <input
              id="ai-tempo-input"
              type="number"
              min={20}
              max={400}
              value={Number.isNaN(brief.tempo) ? "" : brief.tempo}
              onChange={(event) =>
                updateTempo(event.target.value === "" ? Number.NaN : Number(event.target.value))
              }
            />
            <label className="ai-checkbox ai-tempo-loop">
              <input
                type="checkbox"
                checked={brief.loop}
                onChange={(event) => update("loop", event.target.checked)}
              />
              {t("fieldLoop")}
            </label>
          </div>
        </div>
        <label className="ai-wide">
          {t("fieldDescription")}
          <textarea
            value={brief.description}
            onChange={(event) => update("description", event.target.value)}
            placeholder={t("placeholderDescription")}
          />
        </label>
      </div>

      <section className="ai-preferences" aria-labelledby="ai-preferences-heading">
        <h3 id="ai-preferences-heading">{t("musicPreferences")}</h3>
        <div className="ai-preference-groups">
          {(Object.keys(AI_CREATE_PREFERENCE_GROUPS) as AiCreatePreferenceGroup[]).map((group) => {
            const definition = AI_CREATE_PREFERENCE_GROUPS[group];
            const freeText = PREFERENCE_FREE_TEXT[group];
            return (
              <fieldset key={group}>
                <legend>{t(definition.labelKey)}</legend>
                <label className="ai-preference-free-text">
                  <span>
                    {t(freeText.labelKey)} · {t("freeTextLabel")}
                  </span>
                  <input
                    value={brief[freeText.briefKey]}
                    onChange={(event) => update(freeText.briefKey, event.target.value)}
                    placeholder={t(freeText.placeholderKey)}
                  />
                </label>
                <div className="ai-preference-options">
                  {definition.options.map((option) => (
                    <label key={option.id} className="ai-checkbox">
                      <input
                        type="checkbox"
                        checked={preferences[group].includes(option.id)}
                        onChange={(event) =>
                          togglePreference(group, option.id, event.target.checked)
                        }
                      />
                      {t(option.labelKey)}
                    </label>
                  ))}
                </div>
              </fieldset>
            );
          })}
        </div>
      </section>

      {desktop && (
        <fieldset className="ai-sources">
          <legend>{t("preferredSoundSources")}</legend>
          <p className="ai-provider-note">{t("preferredSoundSourcesNote")}</p>
          <label className="ai-checkbox">
            <input
              type="checkbox"
              checked={sendAllSources}
              disabled={!allSourcesAvailable}
              onChange={(event) => setSendAllSources(event.target.checked)}
            />
            {t("sendAllSources")}
          </label>
          <p className="ai-provider-note">{t("sendAllSourcesNote")}</p>
          {allSourcesActive && isLargePrompt(prompt) && (
            <p className="ai-provider-note ai-large-prompt-warning" role="status">
              {t("largePromptWarning", { chars: prompt.length })}
            </p>
          )}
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
                  disabled={sendAllSources}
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

      {desktop && (
        <div className="ai-actions">
          <button
            type="button"
            className="ai-primary"
            data-primary="true"
            onClick={() => void generate()}
            disabled={disabled || generating || !providerReady}
          >
            {t("generate")}
          </button>
          <span
            className={
              generating
                ? "ai-generation-status"
                : generationStatus === "loaded"
                  ? "ai-generation-status ai-generation-finished"
                  : generationStatus === "autoLoadFailed"
                    ? "ai-generation-status ai-generation-failed"
                    : "ai-generation-status"
            }
            role="status"
            aria-live="polite"
          >
            {generating
              ? t("requestingProvider")
              : generationStatus === "loaded"
                ? t("generationLoaded")
                : generationStatus === "autoLoadFailed"
                  ? t("generationAutoLoadFailed")
                  : ""}
          </span>
        </div>
      )}
      {!providerReady && (
        <div className="ai-actions ai-callout">
          <p className="ai-provider-note">{t("configureProvider")}</p>
          <button type="button" onClick={onOpenSettings}>
            {t("openSettings")}
          </button>
        </div>
      )}

      <div className="ai-result">
        <label htmlFor="ai-result-input">{t("aiResult")}</label>
        <p className="ai-provider-note">{t("aiResultNote")}</p>
        <textarea
          id="ai-result-input"
          className="ai-result-textarea"
          rows={8}
          value={result}
          readOnly={generating}
          onChange={(event) => setResult(event.target.value)}
          placeholder={t("aiResultPlaceholder")}
        />
        <div className="ai-actions">
          <button
            type="button"
            className={loadHighlighted ? "ai-primary" : undefined}
            data-primary={loadHighlighted ? "true" : undefined}
            onClick={() => void loadFromText(result)}
            disabled={disabled || generating || !result.trim()}
          >
            {t("loadAiProject")}
          </button>
          <button
            type="button"
            onClick={() => void copyResultJson()}
            disabled={generating || !result.trim()}
          >
            {t("copyJson")}
          </button>
        </div>
      </div>
      {message && <p className="status">{formatMessage(t, message)}</p>}
      {error && <p className="error ai-error">{formatMessage(t, error)}</p>}

      <details className="ai-preview-details">
        <summary>{t("promptPreview")}</summary>
        <div className="ai-actions">
          <button type="button" onClick={() => void copyPrompt()}>
            {t("copyPrompt")}
          </button>
        </div>
        <pre className="ai-preview" aria-label={t("promptPreview")}>
          {prompt}
        </pre>
      </details>
      {copyFailed && (
        <pre className="ai-preview ai-preview-fallback" aria-label={t("promptFallbackLabel")}>
          {prompt}
        </pre>
      )}
    </section>
  );
}
