import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { useState } from "react";

import { applyProjectPatch, isTauri } from "../tauri";
import { summarizeProjectChange } from "./changeSummary";
import { parseAiPatch } from "./parse";
import { buildPatchPrompt, buildPatchRepairPrompt, formatPatchErrors } from "./patchPrompt";
import { requestAiProject, type AiProviderSettings } from "./provider";

type Props = {
  /** Current project JSON text, sent to the provider as the edit base. */
  projectJson: string;
  provider: AiProviderSettings;
  instruction: string;
  onInstructionChange: (value: string) => void;
  onOpenSettings: () => void;
  /** Called only after the Rust patch command returned a valid project. */
  onLoad: (json: string, summary: string, warnings: number) => void;
  /** Current project file path; selects the sound sources directory. */
  projectPath?: string | null;
  /** True while WAV export or a dialog runs; loading would race it. */
  disabled?: boolean;
};

export function AiModifyPanel({
  projectJson,
  provider,
  instruction,
  onInstructionChange,
  onOpenSettings,
  onLoad,
  projectPath = null,
  disabled = false,
}: Props) {
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const desktop = isTauri();
  const providerReady =
    provider.baseUrl.trim() !== "" && provider.model.trim() !== "" && provider.apiKey.trim() !== "";

  type Attempt =
    | { ok: true; json: string; warnings: number }
    | { ok: false; output: string; errors: string[] };

  // One provider round-trip: parse + apply. Provider/network failures throw and are
  // never retried; only parse or validation failures come back as `ok: false`.
  async function attempt(prompt: string): Promise<Attempt> {
    const text = await requestAiProject(provider, prompt, (url, init) => tauriFetch(url, init));
    const parsed = parseAiPatch(text);
    if (!parsed.ok) {
      return { ok: false, output: text, errors: [parsed.error] };
    }
    const outcome = await applyProjectPatch(
      projectJson,
      JSON.stringify(parsed.value),
      projectPath ?? undefined,
    );
    if (!outcome.ok || outcome.json === null) {
      const lines = formatPatchErrors(outcome.report.errors);
      return {
        ok: false,
        output: text,
        errors: lines.length > 0 ? lines : ["The patch was rejected."],
      };
    }
    return { ok: true, json: outcome.json, warnings: outcome.report.warnings.length };
  }

  async function modify() {
    const request = instruction.trim();
    if (request === "") return;
    if (!providerReady) {
      setError(null);
      setStatus("Configure the provider in Settings first.");
      return;
    }
    setGenerating(true);
    setError(null);
    setStatus("Requesting AI provider…");
    try {
      const first = await attempt(buildPatchPrompt(projectJson, request));
      if (first.ok) {
        const summary = summarizeProjectChange(projectJson, first.json);
        onLoad(first.json, summary, first.warnings);
        setError(null);
        setStatus(`Modified. ${summary} · ${first.warnings} warning(s).`);
        return;
      }
      // Parse or validation failed: retry exactly once with the concrete errors.
      setStatus("Retrying with validation feedback…");
      const repair = buildPatchRepairPrompt(projectJson, request, first.output, first.errors);
      const second = await attempt(repair);
      if (second.ok) {
        const summary = summarizeProjectChange(projectJson, second.json);
        onLoad(second.json, summary, second.warnings);
        setError(null);
        setStatus(`Modified after retry. ${summary} · ${second.warnings} warning(s).`);
        return;
      }
      setError(`${second.errors.join("\n")}\n(Retried once with validation feedback.)`);
      setStatus(null);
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
              onChange={(event) => onInstructionChange(event.target.value)}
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
            <div className="ai-actions">
              <p className="ai-provider-note">Configure the provider in Settings first.</p>
              <button type="button" onClick={onOpenSettings}>
                Open Settings
              </button>
            </div>
          )}
          {status && <p className="status">{status}</p>}
          {error && <p className="error ai-error">{error}</p>}
        </div>
      )}
    </details>
  );
}
