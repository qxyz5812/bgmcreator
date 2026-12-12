import { useState } from "react";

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
  const [versions, setVersions] = useState<ProjectVersion[]>(() => listVersions());
  const [message, setMessage] = useState<string | null>(null);

  function saveVersion() {
    const project = parseProject(jsonText).project;
    const version: ProjectVersion = {
      id: newId(),
      saved_at: new Date(Date.now()).toISOString(),
      title: project?.title.trim() || project?.id || "Untitled",
      json: jsonText,
    };
    setVersions(addVersion(undefined, version));
    setMessage("Saved version.");
  }

  function deleteVersion(id: string) {
    setVersions(removeVersion(undefined, id));
  }

  return (
    <section className="panel">
      <h2>Versions</h2>
      <div className="toolbar">
        <button onClick={saveVersion} disabled={disabled}>
          Save version
        </button>
      </div>
      {message && <p className="status">{message}</p>}
      {versions.length === 0 ? (
        <p className="muted">No saved versions.</p>
      ) : (
        <ul className="issues">
          {versions.map((version) => (
            <li key={version.id}>
              <span className="path">{formatSavedAt(version.saved_at)}</span>
              <p>{version.title}</p>
              <button onClick={() => onRestore(version.json)} disabled={disabled}>
                Restore
              </button>{" "}
              <button onClick={() => deleteVersion(version.id)} disabled={disabled}>
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
