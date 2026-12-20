import { ask, open } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";

import { formatMessage, useI18n, type Translate, type UiMessage } from "./i18n";
import {
  formatConflictPrompt,
  formatDeletePrompt,
  type TrackReference,
} from "./soundSources";
import {
  deleteSoundSource,
  importSoundSource,
  isTauri,
  listSoundSources,
  type SoundSourceImport,
  type SoundSourceList,
  type SoundSourceSummary,
  type ValidationIssue,
} from "./tauri";

type Props = {
  /** True while exporting or a dialog runs. */
  disabled?: boolean;
  /** Current project tracks, used for delete confirmation and fallback edits. */
  tracks?: TrackReference[];
  /** Apply the undoable fallback edit to the current project. */
  onFallbackSource?: (sourceId: string) => boolean;
};

type ImportKind = "file" | "folder";

function exportWarning(commercialUse: string, t: Translate): string | null {
  if (commercialUse === "not_allowed") {
    return t("commercialNotAllowed");
  }
  if (commercialUse === "unknown") {
    return t("commercialUnknown");
  }
  return null;
}

function IssueList({ issues }: { issues: ValidationIssue[] }) {
  return (
    <ul className="issues">
      {issues.map((issue, index) => (
        <li key={index}>
          <code>{issue.code}</code> <span className="path">{issue.path || "/"}</span>
          <p>{issue.message}</p>
          {issue.hint && <p className="hint">{issue.hint}</p>}
        </li>
      ))}
    </ul>
  );
}

export function SoundSourcesPanel({ disabled = false, tracks = [], onFallbackSource }: Props) {
  const { t } = useI18n();
  const desktop = isTauri();
  const [list, setList] = useState<SoundSourceList | null>(null);
  const [loading, setLoading] = useState(false);
  const [importingKind, setImportingKind] = useState<ImportKind | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [message, setMessage] = useState<UiMessage | null>(null);
  const [actionStatus, setActionStatus] = useState<{
    ok: boolean;
    message: UiMessage;
  } | null>(null);
  const [actionIssues, setActionIssues] = useState<ValidationIssue[]>([]);
  const requestRef = useRef(0);

  const importing = importingKind !== null;
  const deleting = deletingId !== null;
  const controlsDisabled = disabled || loading || importing || deleting;

  async function load() {
    const request = ++requestRef.current;
    setLoading(true);
    setMessage(null);
    try {
      const next = await listSoundSources();
      if (request !== requestRef.current) return;
      setList(next);
    } catch (error) {
      if (request !== requestRef.current) return;
      setMessage({ key: "soundSourcesLoadFailed", params: { error: String(error) } });
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }

  async function handleImportOutcome(
    path: string,
    result: SoundSourceImport,
    allowConflictPrompt: boolean,
  ): Promise<void> {
    if (result.ok) {
      setActionIssues([]);
      setActionStatus({ ok: true, message: { key: "soundSourcesImportSucceeded" } });
      await load();
      return;
    }
    if (allowConflictPrompt && result.conflicts.length > 0) {
      const confirmed = await ask(formatConflictPrompt(result.conflicts, t), {
        title: t("soundSourcesOverwriteTitle"),
        kind: "warning",
      });
      if (!confirmed) return;
      const retried = await importSoundSource(path, true);
      await handleImportOutcome(path, retried, false);
      return;
    }
    setActionIssues(result.issues);
    setActionStatus({ ok: false, message: { key: "soundSourcesImportFailed" } });
    if (result.imported.length > 0) await load();
  }

  async function importSource(kind: ImportKind) {
    if (importing || deleting) return;
    setImportingKind(kind);
    try {
      const selected =
        kind === "file"
          ? await open({
              multiple: false,
              directory: false,
              filters: [{ name: t("soundSourcesFilterName"), extensions: ["zip", "sf2"] }],
            })
          : await open({ directory: true, multiple: false });
      if (selected === null) return;
      const result = await importSoundSource(selected, false);
      await handleImportOutcome(selected, result, true);
    } catch (error) {
      setActionIssues([]);
      setActionStatus({
        ok: false,
        message: { key: "soundSourcesImportError", params: { error: String(error) } },
      });
    } finally {
      setImportingKind(null);
    }
  }

  async function deleteSource(source: SoundSourceSummary) {
    if (importing || deleting) return;
    const affected = tracks.filter((track) => track.sourceId === source.id);
    const confirmed = await ask(formatDeletePrompt(source, affected, t), {
      title: t("soundSourcesDeleteTitle"),
      kind: "warning",
    });
    if (!confirmed) return;
    setDeletingId(source.id);
    try {
      const result = await deleteSoundSource(source.id);
      if (result.ok) {
        if (affected.length > 0) onFallbackSource?.(source.id);
        setActionIssues([]);
        setActionStatus({ ok: true, message: { key: "soundSourcesDeleteSucceeded" } });
        await load();
      } else {
        setActionIssues(result.issues);
        setActionStatus({ ok: false, message: { key: "soundSourcesDeleteFailed" } });
      }
    } catch (error) {
      setActionIssues([]);
      setActionStatus({
        ok: false,
        message: { key: "soundSourcesDeleteError", params: { error: String(error) } },
      });
    } finally {
      setDeletingId(null);
    }
  }

  useEffect(() => {
    if (desktop) void load();
    // Refresh re-reads the app-level sound source library directory.
  }, [desktop]);

  if (!desktop) {
    return (
      <section className="panel">
        <h2>{t("soundSourcesHeading")}</h2>
        <p className="muted">{t("soundSourcesDesktopOnly")}</p>
      </section>
    );
  }

  return (
    <section className="panel">
      <h2>{t("soundSourcesHeading")}</h2>
      <div className="toolbar">
        <button onClick={() => void load()} disabled={controlsDisabled}>
          {loading ? t("refreshing") : t("refresh")}
        </button>
        <button onClick={() => void importSource("file")} disabled={controlsDisabled}>
          {importingKind === "file" ? t("importing") : t("soundSourcesImportFile")}
        </button>
        <button onClick={() => void importSource("folder")} disabled={controlsDisabled}>
          {importingKind === "folder" ? t("importing") : t("soundSourcesImportFolder")}
        </button>
      </div>
      {message && <p className="error">{formatMessage(t, message)}</p>}
      {actionStatus && (
        <p className={actionStatus.ok ? "ok" : "error"}>
          {formatMessage(t, actionStatus.message)}
        </p>
      )}
      {actionIssues.length > 0 && <IssueList issues={actionIssues} />}
      {list && (
        <>
          <p className="muted">
            {t("directoryLabel")}
            <code>{list.directory || t("unknownValue")}</code>
          </p>
          <p className="muted">
            {t("soundSourcesScanPrefix")}
            <code>sound-sources</code>
            {t("soundSourcesScanSuffix")}
          </p>
          {list.sources.length === 0 ? (
            <p className="muted">{t("noSoundSources")}</p>
          ) : (
            <ul className="issues">
              {list.sources.map((source) => {
                const warning = exportWarning(source.commercial_use, t);
                return (
                  <li key={source.id}>
                    <strong>{source.name}</strong>{" "}
                    <span className="path">{source.id}</span>
                    {source.builtin && (
                      <span className="muted"> · {t("sourceBuiltin")}</span>
                    )}
                    {!source.builtin && (
                      <>
                        {" "}
                        <button
                          type="button"
                          onClick={() => void deleteSource(source)}
                          disabled={controlsDisabled}
                        >
                          {deletingId === source.id ? t("deleting") : t("delete")}
                        </button>
                      </>
                    )}
                    <p className="muted">
                      {t("sourceMeta", {
                        type: source.type,
                        version: source.version || t("unknownValue"),
                        license: source.commercial_use,
                        count: source.presets.length,
                      })}
                    </p>
                    {warning && <p className="error">{warning}</p>}
                  </li>
                );
              })}
            </ul>
          )}
          {list.issues.length > 0 && <IssueList issues={list.issues} />}
        </>
      )}
    </section>
  );
}
