import { useMemo, useRef, useState } from "react";

import demo from "../crates/music-core/tests/fixtures/demo.json";
import { AiCreatePanel } from "./ai/AiCreatePanel";
import { exportProject, exportStems } from "./audio/export";
import { defaultTrackSettings } from "./audio/schedule";
import { Editor, type EditorHandle } from "./editor/Editor";
import {
  applyProjectToJson,
  barTicks,
  findUnparsedNoteTracks,
  parseProject,
  stampUpdatedAt,
  type NotePatch,
  type ProjectView,
  type Track,
} from "./project";
import { isTauri, validateJson, type ValidationIssue, type ValidationReport } from "./tauri";

const demoJson = JSON.stringify(demo, null, 2);

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  // WebKitGTK/WebView2 may still read the blob after click() returns; revoke later.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function App() {
  const [jsonText, setJsonText] = useState(demoJson);
  const [report, setReport] = useState<ValidationReport | null>(null);
  const [status, setStatus] = useState("Demo project loaded.");
  const [loadNonce, setLoadNonce] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [manifestFile, setManifestFile] = useState<{ name: string; json: string } | null>(null);
  const [stemFiles, setStemFiles] = useState<Array<{ name: string; blob: Blob }> | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const editorRef = useRef<EditorHandle>(null);
  const parsed = useMemo(() => parseProject(jsonText), [jsonText]);
  const invalidNoteTracks = useMemo(
    () => (parsed.project ? findUnparsedNoteTracks(jsonText, parsed.project) : []),
    [jsonText, parsed],
  );
  const desktop = isTauri();

  function loadDemo() {
    if (exporting) return;
    setJsonText(demoJson);
    setReport(null);
    setStatus("Demo project loaded.");
    setLoadNonce((nonce) => nonce + 1);
    setDirty(false);
    setManifestFile(null);
    setStemFiles(null);
  }

  async function openFile(file: File | undefined) {
    if (!file || exporting) return;
    try {
      setJsonText(await file.text());
      setReport(null);
      setStatus(`Loaded ${file.name}.`);
      setLoadNonce((nonce) => nonce + 1);
      setDirty(false);
      setManifestFile(null);
      setStemFiles(null);
    } catch (error) {
      setStatus(`Could not read file: ${String(error)}`);
    }
  }

  function loadAiProject(text: string) {
    if (exporting) return;
    setJsonText(text);
    setReport(null);
    setStatus("AI project loaded.");
    setLoadNonce((nonce) => nonce + 1);
    setDirty(false);
    setManifestFile(null);
    setStemFiles(null);
  }

  function applyEdit(patch: NotePatch) {
    const next = applyProjectToJson(jsonText, patch);
    if (next === null) {
      setStatus("Cannot apply edit: project JSON must be an object.");
      return;
    }
    if (next === jsonText) return; // no-op edit: keep the project clean
    setJsonText(next);
    setReport(null);
    setStatus("Project edited.");
    setDirty(true);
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
    setDirty(false);
  }

  async function exportWav() {
    const project = parsed.project;
    if (!project || exporting) return;
    setExporting(true);
    setStatus("Rendering…");
    // Let the disabled button and status paint before the offline render blocks.
    await new Promise((resolve) => setTimeout(resolve, 0));
    editorRef.current?.stop();
    const settings = editorRef.current?.trackSettings() ?? defaultTrackSettings(project);
    try {
      const result = await exportProject(project, settings);
      downloadBlob(new Blob([result.wav], { type: "audio/wav" }), result.wavFile);
      // Browsers may allow only one automatic download; give the WAV a head start
      // and keep the manifest reachable as a manual button below.
      await new Promise((resolve) => setTimeout(resolve, 100));
      downloadBlob(
        new Blob([result.manifestJson], { type: "application/json" }),
        result.manifestFile,
      );
      setManifestFile({ name: result.manifestFile, json: result.manifestJson });
      setStatus(`Exported ${result.wavFile} + ${result.manifestFile}.`);
    } catch (error) {
      setStatus(`Export failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setExporting(false);
    }
  }

  async function exportStemPackage() {
    const project = parsed.project;
    if (!project || exporting) return;
    setExporting(true);
    setStemFiles(null);
    setStatus(`Rendering stems 0/${project.tracks.length}…`);
    // Let the disabled buttons and status paint before the offline render blocks.
    await new Promise((resolve) => setTimeout(resolve, 0));
    editorRef.current?.stop();
    try {
      const result = await exportStems(project, {
        onProgress: (done, total) => setStatus(`Rendering stems ${done}/${total}…`),
      });
      const files = [
        {
          name: result.manifestFile,
          blob: new Blob([result.manifestJson], { type: "application/json" }),
        },
        ...result.stems.map((stem) => ({
          name: stem.file,
          blob: new Blob([stem.wav], { type: "audio/wav" }),
        })),
      ];
      // Browsers may allow only one automatic download; keep every file as a
      // manual button below so nothing is lost when the rest are blocked.
      for (const file of files) {
        downloadBlob(file.blob, file.name);
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      setStemFiles(files);
      setStatus(`Exported ${result.manifestFile} + ${result.stems.length} stem(s).`);
    } catch (error) {
      setStatus(`Export failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setExporting(false);
    }
  }

  return (
    <main className="app">
      <header>
        <h1>BGM Tools</h1>
        <p className="subtitle">Phase 1 · Project Shell</p>
        <div className="toolbar">
          <button onClick={loadDemo} disabled={exporting}>
            Load demo
          </button>
          <button onClick={() => fileInput.current?.click()} disabled={exporting}>
            Open JSON
          </button>
          <button onClick={validate}>Validate</button>
          <button onClick={save}>Save JSON</button>
          <button
            onClick={() => void exportWav()}
            disabled={exporting || !parsed.project}
            title="WAV export uses current mute/solo/volume; pan is not applied in v1."
          >
            {exporting ? "Rendering…" : "Export WAV"}
          </button>
          <button
            onClick={() => void exportStemPackage()}
            disabled={exporting || !parsed.project}
            title="Stems keep unit track gain; mixer gain is in the manifest default_volume (apply once). Stems ignore mute/solo and the current session mix. Import the adaptive manifest in Godot."
          >
            {exporting ? "Rendering…" : "Export Stems"}
          </button>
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
        <p className="status">
          {status}
          {dirty && <span className="dirty"> · Unsaved changes</span>}
        </p>
        {manifestFile && (
          <p className="status">
            Manifest:{" "}
            <button
              onClick={() =>
                downloadBlob(
                  new Blob([manifestFile.json], { type: "application/json" }),
                  manifestFile.name,
                )
              }
            >
              Download {manifestFile.name}
            </button>
          </p>
        )}
        {stemFiles && (
          <p className="status">
            Stems:{" "}
            {stemFiles.map((file) => (
              <button key={file.name} onClick={() => downloadBlob(file.blob, file.name)}>
                Download {file.name}
              </button>
            ))}
          </p>
        )}
        {!desktop && (
          <p className="notice">
            Browser preview: validation runs in the desktop app.
          </p>
        )}
      </header>

      <AiCreatePanel onLoad={loadAiProject} disabled={exporting} />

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
        <Editor
          key={parsed.project.id || "project"}
          ref={editorRef}
          project={parsed.project}
          resetKey={loadNonce}
          editable={invalidNoteTracks.length === 0}
          onEdit={applyEdit}
        />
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
