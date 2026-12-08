import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { useEffect, useMemo, useRef, useState } from "react";

import { parseProject } from "../project";
import { isTauri, validateJson } from "../tauri";
import { parseAiProject } from "./parse";
import { DEFAULT_BRIEF, buildPrompt, type AiBrief } from "./prompt";
import {
  loadProviderSettings,
  requestAiProject,
  saveProviderSettings,
  type AiProviderSettings,
} from "./provider";

type Props = {
  /** Called only after the pasted JSON passed the available checks. */
  onLoad: (json: string) => void;
  /** True while WAV export runs; loading would race the export's status/manifest. */
  disabled?: boolean;
};

export function AiCreatePanel({ onLoad, disabled = false }: Props) {
  const [brief, setBrief] = useState<AiBrief>(DEFAULT_BRIEF);
  const [paste, setPaste] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [copyFailed, setCopyFailed] = useState(false);
  const [provider, setProvider] = useState<AiProviderSettings>(() => loadProviderSettings());
  const [generating, setGenerating] = useState(false);
  const fallbackRef = useRef<HTMLTextAreaElement>(null);
  const prompt = useMemo(() => buildPrompt(brief), [brief]);
  const desktop = isTauri();
  const providerReady =
    provider.baseUrl.trim() !== "" && provider.model.trim() !== "" && provider.apiKey.trim() !== "";

  useEffect(() => {
    if (!copyFailed) return;
    fallbackRef.current?.focus();
    fallbackRef.current?.select();
  }, [copyFailed]);

  function update<K extends keyof AiBrief>(key: K, value: AiBrief[K]) {
    setBrief((previous) => ({ ...previous, [key]: value }));
  }

  function updateProvider<K extends keyof AiProviderSettings>(
    key: K,
    value: AiProviderSettings[K],
  ) {
    const next = { ...provider, [key]: value };
    setProvider(next);
    saveProviderSettings(next);
  }

  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopyFailed(false);
      setError(null);
      setMessage("Prompt copied to clipboard.");
    } catch {
      setCopyFailed(true);
      setError(null);
      setMessage("Clipboard unavailable; select and copy the prompt below.");
    }
  }

  async function loadFromText(text: string) {
    const parsed = parseAiProject(text);
    if (!parsed.ok) {
      setError(parsed.error);
      setMessage(null);
      return;
    }
    const json = JSON.stringify(parsed.value, null, 2);

    if (desktop) {
      try {
        const report = await validateJson(json);
        if (report.errors.length > 0) {
          setError(
            report.errors
              .map((issue) => `${issue.code} ${issue.path || "/"} — ${issue.message}`)
              .join("\n"),
          );
          setMessage(null);
          return;
        }
        setError(null);
        onLoad(json);
        setMessage(
          report.warnings.length > 0
            ? `AI project loaded with ${report.warnings.length} warning(s).`
            : "AI project loaded.",
        );
      } catch (failure) {
        setError(`Validation failed: ${String(failure)}`);
        setMessage(null);
      }
      return;
    }

    const view = parseProject(json);
    if (!view.project) {
      setError(`Could not read project: ${view.error}`);
      setMessage(null);
      return;
    }
    if (view.project.schema_version !== "1.0" || view.project.ppq !== 480) {
      setError('Unsupported project: schema_version must be "1.0" and ppq must be 480.');
      setMessage(null);
      return;
    }
    setError(null);
    onLoad(json);
    setMessage("AI project loaded (browser preview; not schema-validated).");
  }

  async function generate() {
    setGenerating(true);
    setError(null);
    setMessage("Requesting AI provider…");
    try {
      const text = await requestAiProject(provider, prompt, (url, init) => tauriFetch(url, init));
      setPaste(text);
      await loadFromText(text);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setMessage(null);
    } finally {
      setGenerating(false);
    }
  }

  return (
    <details className="panel ai-create" open>
      <summary>AI Create</summary>
      <div className="ai-form">
        <label>
          Scene / use
          <input
            value={brief.scene}
            onChange={(event) => update("scene", event.target.value)}
            placeholder="village / combat / menu"
          />
        </label>
        <label>
          Style
          <input
            value={brief.style}
            onChange={(event) => update("style", event.target.value)}
            placeholder="jrpg / orchestral / 8-bit"
          />
        </label>
        <label>
          Mood
          <input
            value={brief.mood}
            onChange={(event) => update("mood", event.target.value)}
            placeholder="gentle / tense"
          />
        </label>
        <label>
          Bars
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
          Tempo (BPM)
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
        <label className="ai-checkbox">
          <input
            type="checkbox"
            checked={brief.loop}
            onChange={(event) => update("loop", event.target.checked)}
          />
          Loop
        </label>
        <label>
          Instruments
          <input
            value={brief.instruments}
            onChange={(event) => update("instruments", event.target.value)}
            placeholder="flute, strings, bass"
          />
        </label>
        <label className="ai-wide">
          Extra description
          <textarea
            value={brief.description}
            onChange={(event) => update("description", event.target.value)}
            placeholder="night market, soft intro, strong loop seam…"
          />
        </label>
      </div>

      {desktop && (
        <div className="ai-provider">
          <div className="ai-form">
            <label>
              Base URL
              <input
                value={provider.baseUrl}
                onChange={(event) => updateProvider("baseUrl", event.target.value)}
                placeholder="https://api.openai.com/v1"
              />
            </label>
            <label>
              Model
              <input
                value={provider.model}
                onChange={(event) => updateProvider("model", event.target.value)}
                placeholder="gpt-4o-mini"
              />
            </label>
            <label>
              API Key
              <input
                type="password"
                autoComplete="off"
                value={provider.apiKey}
                onChange={(event) => updateProvider("apiKey", event.target.value)}
              />
            </label>
          </div>
          <p className="ai-provider-note">Stored locally on this device. Desktop only.</p>
        </div>
      )}

      <div className="ai-actions">
        <button onClick={() => void copyPrompt()}>Copy prompt</button>
        {desktop && (
          <button
            onClick={() => void generate()}
            disabled={disabled || generating || !providerReady}
          >
            Generate with provider
          </button>
        )}
      </div>
      {copyFailed && (
        <textarea
          ref={fallbackRef}
          className="ai-preview"
          readOnly
          rows={10}
          value={prompt}
          aria-label="Prompt fallback"
        />
      )}

      <div className="ai-paste">
        <label>
          Paste AI JSON
          <textarea
            rows={8}
            value={paste}
            onChange={(event) => setPaste(event.target.value)}
            placeholder="Paste raw JSON, ```json fences, or text with explanation around it."
          />
        </label>
        <div className="ai-actions">
          <button onClick={() => void loadFromText(paste)} disabled={disabled || !paste.trim()}>
            Load AI project
          </button>
        </div>
      </div>
      {message && <p className="status">{message}</p>}
      {error && <p className="error ai-error">{error}</p>}

      <details className="ai-preview-details">
        <summary>Prompt preview</summary>
        <textarea className="ai-preview" readOnly rows={14} value={prompt} />
      </details>
    </details>
  );
}
