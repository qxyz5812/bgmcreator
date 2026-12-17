import { useEffect, useRef, useState } from "react";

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

function exportWarning(commercialUse: string): string | null {
  if (commercialUse === "not_allowed") {
    return "Commercial use not allowed; export will be blocked.";
  }
  if (commercialUse === "unknown") {
    return "Commercial use unknown; export will be blocked until the license is confirmed.";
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
  const desktop = isTauri();
  const [list, setList] = useState<SoundSourceList | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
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
      setMessage(`Could not load sound sources: ${String(error)}`);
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
        <h2>Sound sources</h2>
        <p className="muted">Sound sources load in the desktop app.</p>
      </section>
    );
  }

  return (
    <section className="panel">
      <h2>Sound sources</h2>
      <div className="toolbar">
        <button onClick={() => void load()} disabled={disabled || loading}>
          {loading ? "Refreshing…" : "Refresh"}
        </button>
      </div>
      {message && <p className="error">{message}</p>}
      {list && (
        <>
          <p className="muted">
            Directory: <code>{list.directory || "(unknown)"}</code>
          </p>
          <p className="muted">
            Scans <code>sound-sources</code> next to the current project file; uses the app
            data directory when no project file is open.
          </p>
          {list.sources.length === 0 ? (
            <p className="muted">No sound sources installed.</p>
          ) : (
            <ul className="issues">
              {list.sources.map((source) => {
                const warning = exportWarning(source.commercial_use);
                return (
                  <li key={source.id}>
                    <strong>{source.name}</strong>{" "}
                    <span className="path">{source.id}</span>
                    <p className="muted">
                      {source.type} · {source.commercial_use} · {source.presets.length} preset(s)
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
