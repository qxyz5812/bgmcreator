import { useMemo, useRef, useState } from "react";

import demo from "../crates/music-core/tests/fixtures/demo.json";
import { Editor } from "./editor/Editor";
import { barTicks, parseProject, stampUpdatedAt, type ProjectView, type Track } from "./project";
import { isTauri, validateJson, type ValidationIssue, type ValidationReport } from "./tauri";

const demoJson = JSON.stringify(demo, null, 2);

export function App() {
  const [jsonText, setJsonText] = useState(demoJson);
  const [report, setReport] = useState<ValidationReport | null>(null);
  const [status, setStatus] = useState("Demo project loaded.");
  const fileInput = useRef<HTMLInputElement>(null);
  const parsed = useMemo(() => parseProject(jsonText), [jsonText]);
  const desktop = isTauri();

  function loadDemo() {
    setJsonText(demoJson);
    setReport(null);
    setStatus("Demo project loaded.");
  }

  async function openFile(file: File | undefined) {
    if (!file) return;
    try {
      setJsonText(await file.text());
      setReport(null);
      setStatus(`Loaded ${file.name}.`);
    } catch (error) {
      setStatus(`Could not read file: ${String(error)}`);
    }
  }

  async function validate() {
    if (!desktop) {
      setStatus("Validation runs in the desktop app.");
      return;
    }
    try {
      const next = await validateJson(jsonText);
      setReport(next);
      setStatus(next.valid ? "Project is valid." : "Project has errors; nothing was saved.");
    } catch (error) {
      setStatus(`Validation failed: ${String(error)}`);
    }
  }

  function save() {
    const stamped = stampUpdatedAt(jsonText);
    if (stamped === null) {
      setStatus("Cannot save: project JSON must be a JSON object.");
      return;
    }
    setJsonText(stamped);
    const blob = new Blob([stamped], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `${parsed.project?.id || "project"}.json`;
    anchor.click();
    URL.revokeObjectURL(url);
    setStatus("Download started.");
  }

  return (
    <main className="app">
      <header>
        <h1>BGM Tools</h1>
        <p className="subtitle">Phase 1 · Project Shell</p>
        <div className="toolbar">
          <button onClick={loadDemo}>Load demo</button>
          <button onClick={() => fileInput.current?.click()}>Open JSON</button>
          <button onClick={validate}>Validate</button>
          <button onClick={save}>Save JSON</button>
          <input
            ref={fileInput}
            type="file"
            accept=".json,application/json"
            hidden
            onChange={(event) => {
              void openFile(event.target.files?.[0]);
              event.target.value = "";
            }}
          />
        </div>
        <p className="status">{status}</p>
        {!desktop && (
          <p className="notice">
            Browser preview: validation runs in the desktop app.
          </p>
        )}
      </header>

      {parsed.project ? (
        <ProjectPanel project={parsed.project} />
      ) : (
        <section className="panel">
          <h2>Project</h2>
          <p className="error">Cannot read project: {parsed.error}</p>
        </section>
      )}

      <ValidationPanel report={report} desktop={desktop} />

      {parsed.project && (
        <Editor key={parsed.project.id || "project"} project={parsed.project} />
      )}

      <details className="panel">
        <summary>Raw JSON</summary>
        <pre>{jsonText}</pre>
      </details>
    </main>
  );
}

function ProjectPanel({ project }: { project: ProjectView }) {
  const ticks = barTicks(project);
  const bars = ticks ? project.length_ticks / ticks : null;
  const notes = project.tracks.reduce((total, track) => total + track.notes.length, 0);

  return (
    <section className="panel">
      <h2>{project.title}</h2>
      <dl className="facts">
        <div>
          <dt>Tempo</dt>
          <dd>{project.tempo} BPM</dd>
        </div>
        <div>
          <dt>Time signature</dt>
          <dd>
            {project.time_signature.numerator}/{project.time_signature.denominator}
          </dd>
        </div>
        <div>
          <dt>Key</dt>
          <dd>
            {project.key.tonic} {project.key.mode}
          </dd>
        </div>
        <div>
          <dt>Length</dt>
          <dd>
            {project.length_ticks} ticks{bars !== null && ` · ${bars} bars`}
          </dd>
        </div>
        <div>
          <dt>Loop</dt>
          <dd>
            {project.loop
              ? `${project.loop.start_tick} → ${project.loop.end_tick}`
              : "linear"}
          </dd>
        </div>
        <div>
          <dt>Tracks</dt>
          <dd>
            {project.tracks.length} · {notes} notes
          </dd>
        </div>
      </dl>

      <table>
        <thead>
          <tr>
            <th>Track</th>
            <th>Role</th>
            <th>Instrument</th>
            <th>Notes</th>
            <th>Mixer</th>
          </tr>
        </thead>
        <tbody>
          {project.tracks.map((track) => (
            <tr key={track.id}>
              <td>
                {track.name} <span className="muted">{track.id}</span>
              </td>
              <td>{track.role}</td>
              <td>
                {track.instrument_ref.source_id} / {track.instrument_ref.preset}
              </td>
              <td>{track.notes.length}</td>
              <td>{mixerSummary(track)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function mixerSummary(track: Track): string {
  const mixer = track.mixer;
  if (!mixer) return "default";
  const parts: string[] = [];
  if (mixer.gain_db !== undefined) parts.push(`${mixer.gain_db} dB`);
  if (mixer.pan !== undefined) parts.push(`pan ${mixer.pan}`);
  if (mixer.mute) parts.push("mute");
  if (mixer.solo) parts.push("solo");
  return parts.length > 0 ? parts.join(" · ") : "default";
}

function ValidationPanel({
  report,
  desktop,
}: {
  report: ValidationReport | null;
  desktop: boolean;
}) {
  return (
    <section className="panel">
      <h2>Validation</h2>
      {!desktop && <p className="muted">Validation runs in the desktop app.</p>}
      {report === null ? (
        desktop ? (
          <p className="muted">Press Validate to check the current JSON.</p>
        ) : null
      ) : (
        <>
          <p className={report.valid ? "ok" : "error"}>
            {report.valid ? "Valid project" : `${report.errors.length} error(s)`} ·{" "}
            {report.warnings.length} warning(s)
          </p>
          {report.errors.length > 0 && <IssueList title="Errors" issues={report.errors} />}
          {report.warnings.length > 0 && (
            <IssueList title="Warnings" issues={report.warnings} />
          )}
        </>
      )}
    </section>
  );
}

function IssueList({ title, issues }: { title: string; issues: ValidationIssue[] }) {
  return (
    <div>
      <h3>{title}</h3>
      <ul className="issues">
        {issues.map((issue, index) => (
          <li key={index}>
            <code>{issue.code}</code> <span className="path">{issue.path || "/"}</span>
            <p>{issue.message}</p>
            {issue.hint && <p className="hint">{issue.hint}</p>}
          </li>
        ))}
      </ul>
    </div>
  );
}
