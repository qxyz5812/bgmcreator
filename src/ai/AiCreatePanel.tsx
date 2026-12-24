import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { useEffect, useMemo, useRef, useState } from "react";

import { formatMessage, useI18n, type UiMessage } from "../i18n";
import { parseProject } from "../project";
import {
  isTauri,
  listSoundSources,
  validateJson,
} from "../tauri";
import { parseAiProject } from "./parse";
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
  const [durationMode, setDurationMode] = useState(false);
  const [durationSeconds, setDurationSeconds] = useState(0);
  const [preferences, setPreferences] = useState<AiCreatePreferences>(
    () => EMPTY_AI_CREATE_PREFERENCES,
  );
  const [paste, setPaste] = useState("");
  const [error, setError] = useState<UiMessage | null>(null);
  const [message, setMessage] = useState<UiMessage | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [sourceSnapshot, setSourceSnapshot] = useState<SoundSourceSnapshot>(
    emptySoundSourceSnapshot,
  );
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourcesLoaded, setSourcesLoaded] = useState(false);
  const [sendAllSources, setSendAllSources] = useState(false);
  const sources = sourceSnapshot.sources;
  const selectedSourceIds = sourceSnapshot.selectedSourceIds;
  const sourceRefreshSequence = useRef(createSoundSourceRefreshSequence());
  const fallbackRef = useRef<HTMLTextAreaElement>(null);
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

  useEffect(() => {
    if (!copyFailed) return;
    fallbackRef.current?.focus();
    fallbackRef.current?.select();
  }, [copyFailed]);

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
        <div className="ai-duration-field">
          <span className="ai-duration-label">{t("fieldBars")}</span>
          {durationMode ? (
            <div className="ai-duration-inputs">
              <label>
                {t("fieldMinutes")}
                <input
                  type="number"
                  min={0}
                  max={99}
                  step={1}
                  value={Math.floor(durationSeconds / 60)}
                  onChange={(event) => updateDuration("minutes", event.target.value)}
                />
              </label>
              <label>
                {t("fieldSeconds")}
                <input
                  type="number"
                  min={0}
                  max={59}
                  step={1}
                  value={durationSeconds % 60}
                  onChange={(event) => updateDuration("seconds", event.target.value)}
                />
              </label>
            </div>
          ) : (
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
          )}
          {durationMode && (
            <span className="ai-duration-result">
              {t("durationBarsResult", { bars: brief.bars })}
            </span>
          )}
          <label className="ai-checkbox">
            <input
              type="checkbox"
              checked={durationMode}
              onChange={(event) => toggleDurationMode(event.target.checked)}
            />
            {t("specifyByDuration")}
          </label>
        </div>
        <label>
          {t("fieldTempo")}
          <input
            type="number"
            min={20}
            max={400}
            value={Number.isNaN(brief.tempo) ? "" : brief.tempo}
            onChange={(event) =>
              updateTempo(event.target.value === "" ? Number.NaN : Number(event.target.value))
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

      <section className="ai-preferences" aria-labelledby="ai-preferences-heading">
        <h3 id="ai-preferences-heading">{t("musicPreferences")}</h3>
        <div className="ai-preference-groups">
          {(Object.keys(AI_CREATE_PREFERENCE_GROUPS) as AiCreatePreferenceGroup[]).map((group) => {
            const definition = AI_CREATE_PREFERENCE_GROUPS[group];
            return (
              <fieldset key={group}>
                <legend>{t(definition.labelKey)}</legend>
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
