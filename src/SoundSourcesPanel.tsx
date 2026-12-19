import { useEffect, useRef, useState } from "react";

import { formatMessage, useI18n, type Translate, type UiMessage } from "./i18n";
import {
  isTauri,
  listSoundSources,
  type SoundSourceList,
  type ValidationIssue,
} from "./tauri";

type Props = {
  /** Current project file path; selects the sound sources directory. */
  projectPath?: string | null;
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

export function SoundSourcesPanel({ projectPath = null, disabled = false }: Props) {
  const { t } = useI18n();
  const desktop = isTauri();
  const [list, setList] = useState<SoundSourceList | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<UiMessage | null>(null);
  const requestRef = useRef(0);

  async function load() {
    const request = ++requestRef.current;
    setLoading(true);
    setMessage(null);
    try {
      const next = await listSoundSources(projectPath ?? undefined);
      if (request !== requestRef.current) return;
      setList(next);
    } catch (error) {
      if (request !== requestRef.current) return;
      setMessage({ key: "soundSourcesLoadFailed", params: { error: String(error) } });
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }

  useEffect(() => {
    if (desktop) void load();
    // Reload when the open project changes; Refresh re-reads the directory.
  }, [desktop, projectPath]);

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
        <button onClick={() => void load()} disabled={disabled || loading}>
          {loading ? t("refreshing") : t("refresh")}
        </button>
      </div>
      {message && <p className="error">{formatMessage(t, message)}</p>}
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
