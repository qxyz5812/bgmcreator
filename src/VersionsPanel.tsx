import { useState } from "react";

import { formatMessage, useI18n, type UiMessage } from "./i18n";
import { parseProject } from "./project";
import {
  addVersion,
  listVersions,
  removeVersion,
  type ProjectVersion,
} from "./versions";

type Props = {
  /** The current project text, stored verbatim as a snapshot. */
  jsonText: string;
  /** Load a saved snapshot into the editor (undoable, dirty). */
  onRestore: (json: string) => void;
  /** True while exporting or a dialog runs. */
  disabled?: boolean;
};

function newId(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function formatSavedAt(savedAt: string): string {
  const date = new Date(savedAt);
  return Number.isNaN(date.getTime()) ? savedAt : date.toLocaleString();
}

export function VersionsPanel({ jsonText, onRestore, disabled = false }: Props) {
  const { t } = useI18n();
  const [versions, setVersions] = useState<ProjectVersion[]>(() => listVersions());
  const [message, setMessage] = useState<UiMessage | null>(null);

  function saveVersion() {
    const project = parseProject(jsonText).project;
    const version: ProjectVersion = {
      id: newId(),
      saved_at: new Date(Date.now()).toISOString(),
      title: project?.title.trim() || project?.id || "Untitled",
      json: jsonText,
    };
    setVersions(addVersion(undefined, version));
    setMessage({ key: "versionSaved" });
  }

  function deleteVersion(id: string) {
    setVersions(removeVersion(undefined, id));
  }

  return (
    <section className="panel">
      <h2>{t("versionsHeading")}</h2>
      <div className="toolbar">
        <button onClick={saveVersion} disabled={disabled}>
          {t("saveVersion")}
        </button>
      </div>
      {message && <p className="status">{formatMessage(t, message)}</p>}
      {versions.length === 0 ? (
        <p className="muted">{t("noSavedVersions")}</p>
      ) : (
        <ul className="version-list">
          {versions.map((version) => (
            <li key={version.id} className="version-item">
              <div className="version-info">
                <strong className="version-title">{version.title}</strong>
                <span className="version-time muted">{formatSavedAt(version.saved_at)}</span>
              </div>
              <div className="version-actions">
                <button onClick={() => onRestore(version.json)} disabled={disabled}>
                  {t("restore")}
                </button>
                <button onClick={() => deleteVersion(version.id)} disabled={disabled}>
                  {t("delete")}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
