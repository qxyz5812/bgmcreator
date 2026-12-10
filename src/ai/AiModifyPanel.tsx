import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { useState } from "react";

import { applyProjectPatch, isTauri } from "../tauri";
import { parseAiPatch } from "./parse";
import { buildPatchPrompt } from "./patchPrompt";
import { loadProviderSettings, requestAiProject } from "./provider";

type Props = {
  /** Current project JSON text, sent to the provider as the edit base. */
  projectJson: string;
  /** Called only after the Rust patch command returned a valid project. */
  onLoad: (json: string) => void;
  /** True while WAV export or a dialog runs; loading would race it. */
  disabled?: boolean;
};

export function AiModifyPanel({ projectJson, onLoad, disabled = false }: Props) {
  const [instruction, setInstruction] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const desktop = isTauri();
  // Reuse the settings owned by AiCreatePanel; this panel never saves or shows secrets.
  const provider = loadProviderSettings();
  const providerReady =
    provider.baseUrl.trim() !== "" && provider.model.trim() !== "" && provider.apiKey.trim() !== "";

  async function modify() {
    const request = instruction.trim();
    if (request === "") return;
    if (!providerReady) {
      setError(null);
      setStatus("Configure the provider in AI Create first.");
      return;
    }
    setGenerating(true);
    setError(null);
    setStatus("Requesting AI provider…");
    try {
      const text = await requestAiProject(
        provider,
        buildPatchPrompt(projectJson, request),
        (url, init) => tauriFetch(url, init),
      );
      const parsed = parseAiPatch(text);
      if (!parsed.ok) {
        setError(parsed.error);
        setStatus(null);
        return;
      }
      const outcome = await applyProjectPatch(projectJson, JSON.stringify(parsed.value));
      if (!outcome.ok || outcome.json === null) {
        setError(
          outcome.report.errors
            .map((issue) => `${issue.code} ${issue.path || "/"} — ${issue.message}`)
            .join("\n") || "The patch was rejected.",
        );
        setStatus(null);
        return;
      }
      onLoad(outcome.json);
      setError(null);
      setStatus(`Modified. ${outcome.report.warnings.length} warning(s).`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      setStatus(null);
    } finally {
      setGenerating(false);
    }
  }

  return (
    <details className="panel ai-modify" open>
      <summary>AI Modify</summary>
      {!desktop ? (
        <p className="muted">AI modification runs in the desktop app.</p>
      ) : (
        <div className="ai-form">
          <label className="ai-wide">
            Modification request
            <textarea
              rows={3}
              value={instruction}
              onChange={(event) => setInstruction(event.target.value)}
              placeholder="e.g. make the melody in bar 2 more tense"
            />
          </label>
          <div className="ai-actions">
            <button
              onClick={() => void modify()}
              disabled={disabled || generating || !instruction.trim()}
            >
              {generating ? "Modifying…" : "Modify project"}
            </button>
          </div>
          {!providerReady && (
            <p className="ai-provider-note">Configure the provider in AI Create first.</p>
          )}
          {status && <p className="status">{status}</p>}
          {error && <p className="error ai-error">{error}</p>}
        </div>
      )}
    </details>
  );
}
