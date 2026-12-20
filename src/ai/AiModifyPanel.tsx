import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import { useState } from "react";

import { formatMessage, useI18n, type UiMessage } from "../i18n";
import { applyProjectPatch, isTauri } from "../tauri";
import { summarizeProjectChange } from "./changeSummary";
import { parseAiPatch } from "./parse";
import { buildPatchPrompt, buildPatchRepairPrompt, formatPatchErrors } from "./patchPrompt";
import { requestAiProject, type AiProviderSettings } from "./provider";
import type { SelectedNotesContext } from "./selectionContext";

type Props = {
  /** Current project JSON text, sent to the provider as the edit base. */
  projectJson: string;
  /** Active-track selected notes from the editor, or null when nothing is selected. */
  selectedNotes?: SelectedNotesContext | null;
  provider: AiProviderSettings;
  instruction: string;
  onInstructionChange: (value: string) => void;
  onOpenSettings: () => void;
  /** Called only after the Rust patch command returned a valid project. */
  onLoad: (json: string, summary: string, warnings: number) => void;
  /** True while WAV export or a dialog runs; loading would race it. */
  disabled?: boolean;
};

export function AiModifyPanel({
  projectJson,
  selectedNotes = null,
  provider,
  instruction,
  onInstructionChange,
  onOpenSettings,
  onLoad,
  disabled = false,
}: Props) {
  const { t } = useI18n();
  const [status, setStatus] = useState<UiMessage | null>(null);
  const [error, setError] = useState<UiMessage | null>(null);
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
    const outcome = await applyProjectPatch(projectJson, JSON.stringify(parsed.value));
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
      setStatus({ key: "configureProvider" });
      return;
    }
    setGenerating(true);
    setError(null);
    setStatus({ key: "requestingProvider" });
    try {
      const first = await attempt(buildPatchPrompt(projectJson, request, selectedNotes));
      if (first.ok) {
        const summary = summarizeProjectChange(projectJson, first.json);
        onLoad(first.json, summary, first.warnings);
        setError(null);
        setStatus({
          key: "modifiedWithSummary",
          params: { summary, warnings: first.warnings },
        });
        return;
      }
      // Parse or validation failed: retry exactly once with the concrete errors.
      setStatus({ key: "retryingValidation" });
      const repair = buildPatchRepairPrompt(
        projectJson,
        request,
        first.output,
        first.errors,
        selectedNotes,
      );
      const second = await attempt(repair);
      if (second.ok) {
        const summary = summarizeProjectChange(projectJson, second.json);
        onLoad(second.json, summary, second.warnings);
        setError(null);
        setStatus({
          key: "modifiedAfterRetry",
          params: { summary, warnings: second.warnings },
        });
        return;
      }
      setError({ raw: second.errors.join("\n"), suffixKey: "retriedNote" });
      setStatus(null);
    } catch (failure) {
      setError({ raw: failure instanceof Error ? failure.message : String(failure) });
      setStatus(null);
    } finally {
      setGenerating(false);
    }
  }

  return (
    <section className="panel ai-modify">
      <h2>{t("aiModifyHeading")}</h2>
      {!desktop ? (
        <p className="muted">{t("aiModifyDesktopOnly")}</p>
      ) : (
        <div className="ai-form">
          {selectedNotes && (
            <p className="muted ai-wide">
              {t("aiModifySelectionSummary", {
                count: selectedNotes.notes.length,
                track: selectedNotes.track_name,
                trackId: selectedNotes.track_id,
                fromBar: selectedNotes.from_bar,
                toBar: selectedNotes.to_bar,
              })}
            </p>
          )}
          <label className="ai-wide">
            {t("modificationRequest")}
            <textarea
              rows={3}
              value={instruction}
              onChange={(event) => onInstructionChange(event.target.value)}
              placeholder={t("placeholderModification")}
            />
          </label>
          <div className="ai-actions">
            <button
              onClick={() => void modify()}
              disabled={disabled || generating || !instruction.trim()}
            >
              {generating ? t("modifying") : t("modifyProject")}
            </button>
          </div>
          {!providerReady && (
            <div className="ai-actions ai-callout">
              <p className="ai-provider-note">{t("configureProvider")}</p>
              <button type="button" onClick={onOpenSettings}>
                {t("openSettings")}
              </button>
            </div>
          )}
          {status && <p className="status">{formatMessage(t, status)}</p>}
          {error && <p className="error ai-error">{formatMessage(t, error)}</p>}
        </div>
      )}
    </section>
  );
}
