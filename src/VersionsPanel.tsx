import { useState } from "react";

import { formatMessage, useI18n, type UiMessage } from "./i18n";
import { parseProject } from "./project";
import {
  addVersion,
  listVersions,
  removeVersion,
  renameVersion,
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
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState("");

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

  function startRename(version: ProjectVersion) {
    setEditingId(version.id);
    setDraftTitle(version.title);
  }

  function cancelRename() {
    setEditingId(null);
    setDraftTitle("");
  }

  function commitRename(id: string) {
    if (draftTitle.trim() === "") return;
    setVersions(renameVersion(undefined, id, draftTitle));
    setEditingId(null);
    setDraftTitle("");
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
          {versions.map((version) =>
            editingId === version.id ? (
              <li key={version.id} className="version-item">
                <div className="version-info">
                  <input
                    aria-label={t("versionNameLabel")}
                    value={draftTitle}
                    onChange={(event) => setDraftTitle(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.nativeEvent.isComposing) return;
                      if (event.key === "Enter") {
                        event.preventDefault();
                        commitRename(version.id);
                      } else if (event.key === "Escape") {
                        event.preventDefault();
                        cancelRename();
                      }
                    }}
                    disabled={disabled}
                    autoFocus
                  />
                  <span className="version-time muted">{formatSavedAt(version.saved_at)}</span>
                </div>
                <div className="version-actions">
                  <button
                    onClick={() => commitRename(version.id)}
                    disabled={disabled || draftTitle.trim() === ""}
                  >
                    {t("save")}
                  </button>
                  <button onClick={cancelRename} disabled={disabled}>
                    {t("cancel")}
                  </button>
                </div>
              </li>
            ) : (
              <li key={version.id} className="version-item">
                <div className="version-info">
                  <strong className="version-title">{version.title}</strong>
                  <span className="version-time muted">{formatSavedAt(version.saved_at)}</span>
                </div>
                <div className="version-actions">
                  <button onClick={() => onRestore(version.json)} disabled={disabled}>
                    {t("restore")}
                  </button>
                  <button onClick={() => startRename(version)} disabled={disabled}>
                    {t("renameVersion")}
                  </button>
                  <button onClick={() => deleteVersion(version.id)} disabled={disabled}>
                    {t("delete")}
                  </button>
                </div>
              </li>
            ),
          )}
        </ul>
      )}
    </section>
  );
}
