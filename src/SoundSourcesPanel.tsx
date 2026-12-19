import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";

import { formatMessage, useI18n, type Translate, type UiMessage } from "./i18n";
import {
  importSoundSource,
  isTauri,
  listSoundSources,
  type SoundSourceList,
  type ValidationIssue,
} from "./tauri";

type Props = {
  /** True while exporting or a dialog runs. */
  disabled?: boolean;
};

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

export function SoundSourcesPanel({ disabled = false }: Props) {
  const { t } = useI18n();
  const desktop = isTauri();
  const [list, setList] = useState<SoundSourceList | null>(null);
  const [loading, setLoading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState<UiMessage | null>(null);
  const [importStatus, setImportStatus] = useState<{
    ok: boolean;
    message: UiMessage;
  } | null>(null);
  const [importIssues, setImportIssues] = useState<ValidationIssue[]>([]);
  const requestRef = useRef(0);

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

  async function importPackage() {
    if (importing) return;
    setImporting(true);
    try {
      const selected = await open({ directory: true, multiple: false });
      if (selected === null) return;
      setImportStatus(null);
      setImportIssues([]);
      const result = await importSoundSource(selected);
      if (result.ok) {
        setImportStatus({
          ok: true,
          message: { key: "soundSourcesImportSucceeded" },
        });
        await load();
      } else {
        setImportIssues(result.issues);
        setImportStatus({
          ok: false,
          message: { key: "soundSourcesImportFailed" },
        });
      }
    } catch (error) {
      setImportIssues([]);
      setImportStatus({
        ok: false,
        message: { key: "soundSourcesImportError", params: { error: String(error) } },
      });
    } finally {
      setImporting(false);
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
        <button onClick={() => void load()} disabled={disabled || loading || importing}>
          {loading ? t("refreshing") : t("refresh")}
        </button>
        <button
          onClick={() => void importPackage()}
          disabled={disabled || loading || importing}
        >
          {importing ? t("importing") : t("import")}
        </button>
      </div>
      {message && <p className="error">{formatMessage(t, message)}</p>}
      {importStatus && (
        <p className={importStatus.ok ? "ok" : "error"}>
          {formatMessage(t, importStatus.message)}
        </p>
      )}
      {importIssues.length > 0 && <IssueList issues={importIssues} />}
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
                    <p className="muted">
                      {t("sourceMeta", {
                        type: source.type,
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
