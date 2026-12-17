import { useMemo, useRef, useState } from "react";

import demo from "../crates/music-core/tests/fixtures/demo.json";
import { AiCreatePanel } from "./ai/AiCreatePanel";
import { AiModifyPanel } from "./ai/AiModifyPanel";
import {
  loadProviderSettings,
  saveProviderSettings,
  type AiProviderSettings,
} from "./ai/provider";
import { AiSettingsPanel } from "./AiSettingsPanel";
import { exportMidi, exportProject, exportStems } from "./audio/export";
import { defaultTrackSettings } from "./audio/schedule";
import { Editor, type EditorHandle } from "./editor/Editor";
import { createHistory, record, redo, undo } from "./history";
import { VersionsPanel } from "./VersionsPanel";
import { SoundSourcesPanel } from "./SoundSourcesPanel";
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
import {
  isTauri,
  openProjectFile,
  pickExportDirectory,
  saveProjectFile,
  validateJson,
  writeExportFiles,
  type ExportFile,
  type ValidationIssue,
  type ValidationReport,
} from "./tauri";

const demoJson = JSON.stringify(demo, null, 2);
const textEncoder = new TextEncoder();

type Tab = "edit" | "ai-create" | "ai-modify" | "sounds" | "versions" | "settings" | "project";

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "edit", label: "Edit" },
  { id: "ai-create", label: "AI Create" },
  { id: "ai-modify", label: "AI Modify" },
  { id: "sounds", label: "Sounds" },
  { id: "versions", label: "Versions" },
  { id: "settings", label: "Settings" },
  { id: "project", label: "Project" },
];

function exportFile(name: string, text: string): ExportFile {
  return { name, data: textEncoder.encode(text) };
}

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
  const [history, setHistory] = useState(() => createHistory(demoJson));
  const [report, setReport] = useState<ValidationReport | null>(null);
  const [status, setStatus] = useState("Demo project loaded.");
  const [loadNonce, setLoadNonce] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [projectPath, setProjectPath] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [manifestFile, setManifestFile] = useState<{ name: string; json: string } | null>(null);
  const [stemFiles, setStemFiles] = useState<Array<{ name: string; blob: Blob }> | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const editorRef = useRef<EditorHandle>(null);
  const dialogBusy = useRef(false);
  const [busy, setBusy] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>("edit");
  const [provider, setProvider] = useState<AiProviderSettings>(() => loadProviderSettings());
  const [modifyInstruction, setModifyInstruction] = useState("");
  const [aiNotice, setAiNotice] = useState<{ summary: string; warnings: number } | null>(null);
  const jsonText = history.present;
  const parsed = useMemo(() => parseProject(jsonText), [jsonText]);
  const invalidNoteTracks = useMemo(
    () => (parsed.project ? findUnparsedNoteTracks(jsonText, parsed.project) : []),
    [jsonText, parsed],
  );
  const desktop = isTauri();

  // dirty: AI-loaded projects are not on disk yet, so they start unsaved.
  // Reset history for a new project; AI loads stay undoable because they modify the open project.
  function loadProjectText(
    text: string,
    nextStatus: string,
    dirty = false,
    historyAction: "reset" | "record" = "reset",
  ): boolean {
    if (exporting || dialogBusy.current) return false;
    setHistory((current) =>
      historyAction === "record" ? record(current, text) : createHistory(text),
    );
    setReport(null);
    setStatus(nextStatus);
    setLoadNonce((nonce) => nonce + 1);
    setDirty(dirty);
    setManifestFile(null);
    setStemFiles(null);
    setAiNotice(null);
    return true;
  }

  function updateProvider(next: AiProviderSettings) {
    setProvider(next);
    saveProviderSettings(next);
  }

  function loadDemo() {
    if (loadProjectText(demoJson, "Demo project loaded.")) setProjectPath(null);
  }

  async function openFile(file: File | undefined) {
    if (!file || exporting || dialogBusy.current) return;
    try {
      if (loadProjectText(await file.text(), `Loaded ${file.name}.`)) setProjectPath(null);
    } catch (error) {
      setStatus(`Could not read file: ${String(error)}`);
    }
  }

  async function openNative() {
    if (exporting || dialogBusy.current) return;
    dialogBusy.current = true;
    setBusy(true);
    try {
      const opened = await openProjectFile();
      if (opened === null) {
        setStatus("Open canceled.");
        return;
      }
      dialogBusy.current = false;
      setBusy(false);
      if (loadProjectText(opened.text, `Loaded ${opened.name}.`)) setProjectPath(opened.path);
    } catch (error) {
      setStatus(`Could not open file: ${String(error)}`);
    } finally {
      dialogBusy.current = false;
      setBusy(false);
    }
  }

  function loadAiProject(text: string) {
    if (loadProjectText(text, "AI project loaded.", true, "record")) setProjectPath(null);
  }

  function loadModifiedProject(text: string, summary: string, warnings: number) {
    if (!loadProjectText(text, "AI modification applied.", true, "record")) return;
    setAiNotice({ summary, warnings });
    setActiveTab("edit");
  }

  function restoreVersion(text: string) {
    loadProjectText(text, "Version restored.", true, "record");
  }

  function applyEdit(patch: NotePatch) {
    const next = applyProjectToJson(jsonText, patch);
    if (next === null) {
      setStatus("Cannot apply edit: project JSON must be an object.");
      return;
    }
    if (next === jsonText) return; // no-op edit: keep the project clean
    setHistory(record(history, next));
    setReport(null);
    setStatus("Project edited.");
    setDirty(true);
    setAiNotice(null);
  }

  function undoEdit() {
    if (exporting || busy || history.past.length === 0) return;
    setHistory(undo(history));
    setReport(null);
    setStatus("Undid edit.");
    setDirty(true);
    setAiNotice(null);
  }

  function redoEdit() {
    if (exporting || busy || history.future.length === 0) return;
    setHistory(redo(history));
    setReport(null);
    setStatus("Redid edit.");
    setDirty(true);
    setAiNotice(null);
  }

  async function validate() {
    if (!desktop) {
      setStatus("Validation runs in the desktop app.");
      return;
    }
    try {
      const next = await validateJson(jsonText, projectPath ?? undefined);
      setReport(next);
      setStatus(next.valid ? "Project is valid." : "Project has errors; nothing was saved.");
      setActiveTab("project");
    } catch (error) {
      setStatus(`Validation failed: ${String(error)}`);
    }
  }

  async function save() {
    if (exporting || dialogBusy.current) return;
    const stamped = stampUpdatedAt(jsonText);
    if (stamped === null) {
      setStatus("Cannot save: project JSON must be a JSON object.");
      return;
    }
    if (!desktop) {
      const blob = new Blob([stamped], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `${parsed.project?.id || "project"}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      // Saving only refreshes updated_at; it is not an undoable edit.
      setHistory({ ...history, present: stamped });
      setStatus("Download started.");
      setDirty(false);
      return;
    }
    dialogBusy.current = true;
    setBusy(true);
    try {
      const saved = await saveProjectFile(stamped, `${parsed.project?.id || "project"}.json`);
      if (saved === null) {
        setStatus("Save canceled.");
        return;
      }
      setReport(saved.report);
      if (saved.report.errors.length > 0) {
        setStatus("Project has errors; nothing was saved.");
        return;
      }
      // Saving only refreshes updated_at; it is not an undoable edit.
      setHistory({ ...history, present: stamped });
      setDirty(false);
      setProjectPath(saved.path);
      setStatus(`Saved ${saved.path}.`);
    } catch (error) {
      setStatus(`Save failed: ${String(error)}`);
    } finally {
      dialogBusy.current = false;
      setBusy(false);
    }
  }

  async function exportWav() {
    const project = parsed.project;
    if (!project || exporting || dialogBusy.current) return;
    setExporting(true);
    try {
      let dir: string | null = null;
      if (desktop) {
        setStatus("Choose an export folder…");
        dir = await pickExportDirectory();
        if (dir === null) {
          setStatus("Export canceled.");
          return;
        }
      }
      setStatus("Rendering…");
      // Let the disabled button and status paint before the offline render blocks.
      await new Promise((resolve) => setTimeout(resolve, 0));
      editorRef.current?.stop();
      const settings = editorRef.current?.trackSettings() ?? defaultTrackSettings(project);
      const result = await exportProject(project, settings);
      if (dir !== null) {
        await writeExportFiles(dir, [
          { name: result.wavFile, data: result.wav },
          exportFile(result.manifestFile, result.manifestJson),
        ]);
        setStatus(`Exported ${result.wavFile} + ${result.manifestFile} to ${dir}.`);
      } else {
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
      }
    } catch (error) {
      setStatus(`Export failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setExporting(false);
    }
  }

  async function exportStemPackage() {
    const project = parsed.project;
    if (!project || exporting || dialogBusy.current) return;
    setExporting(true);
    setStemFiles(null);
    try {
      let dir: string | null = null;
      if (desktop) {
        setStatus("Choose an export folder…");
        dir = await pickExportDirectory();
        if (dir === null) {
          setStatus("Export canceled.");
          return;
        }
      }
      setStatus("Rendering stems…");
      // Let the disabled buttons and status paint before the offline render blocks.
      await new Promise((resolve) => setTimeout(resolve, 0));
      editorRef.current?.stop();
      const result = await exportStems(project, {
        onProgress: (done, total) => setStatus(`Rendering stems ${done}/${total}…`),
      });
      if (dir !== null) {
        await writeExportFiles(dir, [
          ...result.stems.map((stem) => ({ name: stem.file, data: stem.wav })),
          exportFile(result.manifestFile, result.manifestJson),
        ]);
        setStatus(
          `Exported ${result.manifestFile} + ${result.stems.length} stem(s) to ${dir}.`,
        );
      } else {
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
      }
    } catch (error) {
      setStatus(`Export failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setExporting(false);
    }
  }

  async function exportMidiFile() {
    const project = parsed.project;
    if (!project || exporting || dialogBusy.current) return;
    setExporting(true);
    try {
      let dir: string | null = null;
      if (desktop) {
        setStatus("Choose an export folder…");
        dir = await pickExportDirectory();
        if (dir === null) {
          setStatus("Export canceled.");
          return;
        }
      }
      const result = exportMidi(project);
      if (dir !== null) {
        await writeExportFiles(dir, [{ name: result.file, data: result.midi }]);
        setStatus(`Exported ${result.file} to ${dir}.`);
      } else {
        downloadBlob(new Blob([result.midi], { type: "audio/midi" }), result.file);
        setStatus(`Exported ${result.file}.`);
      }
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
          <button onClick={loadDemo} disabled={exporting || busy}>
            Load demo
          </button>
          <button
            onClick={() => (desktop ? void openNative() : fileInput.current?.click())}
            disabled={exporting || busy}
          >
            Open JSON
          </button>
          <button onClick={undoEdit} disabled={exporting || busy || history.past.length === 0}>
            Undo
          </button>
          <button onClick={redoEdit} disabled={exporting || busy || history.future.length === 0}>
            Redo
          </button>
          <button onClick={validate} disabled={busy}>
            Validate
          </button>
          <button onClick={() => void save()} disabled={exporting || busy}>
            Save JSON
          </button>
          <button
            onClick={() => void exportWav()}
            disabled={exporting || busy || !parsed.project}
            title="WAV export uses current mute/solo/volume; pan is not applied in v1."
          >
            {exporting ? "Exporting…" : "Export WAV"}
          </button>
          <button
            onClick={() => void exportStemPackage()}
            disabled={exporting || busy || !parsed.project}
            title="Ungrouped stems keep unit track gain and put mixer gain in the manifest default_volume (apply once). Grouped stems (track.stem_id) bake each track's gain into the WAV and use default_volume = 1.0. Stems ignore mute/solo and the current session mix. Import the adaptive manifest in Godot."
          >
            {exporting ? "Exporting…" : "Export Stems"}
          </button>
          <button
            onClick={() => void exportMidiFile()}
            disabled={exporting || busy || !parsed.project}
            title="MIDI writes the score only: all tracks, channel 0, loop and section markers. Mute/solo/volume and pan are not applied."
          >
            {exporting ? "Exporting…" : "Export MIDI"}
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

      <div className="tabs" role="tablist" aria-label="Pages">
        {TABS.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`tab-${tab.id}`}
            aria-selected={activeTab === tab.id}
            aria-controls={`panel-${tab.id}`}
            className={activeTab === tab.id ? "tab active" : "tab"}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div
        className="tab-panel"
        role="tabpanel"
        id="panel-edit"
        aria-labelledby="tab-edit"
        hidden={activeTab !== "edit"}
      >
        {aiNotice && (
          <div className="ai-notice">
            <p>
              AI modification applied: {aiNotice.summary} · {aiNotice.warnings} warning(s).
            </p>
            <button
              type="button"
              onClick={() => {
                undoEdit();
                setAiNotice(null);
              }}
              disabled={exporting || busy}
            >
              Undo
            </button>
            <button type="button" onClick={() => setAiNotice(null)}>
              Dismiss
            </button>
          </div>
        )}
        {parsed.project ? (
          <>
            <ProjectSummary project={parsed.project} />
            <Editor
              key={parsed.project.id || "project"}
              ref={editorRef}
              project={parsed.project}
              resetKey={loadNonce}
              editable={invalidNoteTracks.length === 0}
              active={activeTab === "edit"}
              onEdit={applyEdit}
              onOpenAiModify={() => setActiveTab("ai-modify")}
              onModifyNoteWithAi={(instruction) => {
                setModifyInstruction(instruction);
                setActiveTab("ai-modify");
              }}
            />
          </>
        ) : (
          <section className="panel">
            <h2>Project</h2>
            <p className="error">Cannot read project: {parsed.error}</p>
          </section>
        )}
      </div>

      <div
        className="tab-panel"
        role="tabpanel"
        id="panel-ai-create"
        aria-labelledby="tab-ai-create"
        hidden={activeTab !== "ai-create"}
      >
        <AiCreatePanel
          provider={provider}
          onOpenSettings={() => setActiveTab("settings")}
          onLoad={loadAiProject}
          disabled={exporting || busy}
        />
      </div>

      <div
        className="tab-panel"
        role="tabpanel"
        id="panel-ai-modify"
        aria-labelledby="tab-ai-modify"
        hidden={activeTab !== "ai-modify"}
      >
        <AiModifyPanel
          projectJson={jsonText}
          provider={provider}
          instruction={modifyInstruction}
          onInstructionChange={setModifyInstruction}
          onOpenSettings={() => setActiveTab("settings")}
          onLoad={loadModifiedProject}
          projectPath={projectPath}
          disabled={exporting || busy}
        />
      </div>

      <div
        className="tab-panel"
        role="tabpanel"
        id="panel-sounds"
        aria-labelledby="tab-sounds"
        hidden={activeTab !== "sounds"}
      >
        <SoundSourcesPanel projectPath={projectPath} disabled={exporting || busy} />
      </div>

      <div
        className="tab-panel"
        role="tabpanel"
        id="panel-versions"
        aria-labelledby="tab-versions"
        hidden={activeTab !== "versions"}
      >
        <VersionsPanel
          jsonText={jsonText}
          onRestore={restoreVersion}
          disabled={exporting || busy}
        />
      </div>

      <div
        className="tab-panel"
        role="tabpanel"
        id="panel-settings"
        aria-labelledby="tab-settings"
        hidden={activeTab !== "settings"}
      >
        <AiSettingsPanel provider={provider} onChange={updateProvider} />
      </div>

      <div
        className="tab-panel"
        role="tabpanel"
        id="panel-project"
        aria-labelledby="tab-project"
        hidden={activeTab !== "project"}
      >
        {parsed.project && <ProjectPanel project={parsed.project} />}
        <ValidationPanel report={report} desktop={desktop} />
        <details className="panel">
          <summary>Raw JSON</summary>
          <pre>{jsonText}</pre>
        </details>
      </div>
    </main>
  );
}

function ProjectFacts({ project }: { project: ProjectView }) {
  const ticks = barTicks(project);
  const bars = ticks ? project.length_ticks / ticks : null;
  const notes = project.tracks.reduce((total, track) => total + track.notes.length, 0);

  return (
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
          {project.loop ? `${project.loop.start_tick} → ${project.loop.end_tick}` : "linear"}
        </dd>
      </div>
      <div>
        <dt>Tracks</dt>
        <dd>
          {project.tracks.length} · {notes} notes
        </dd>
      </div>
    </dl>
  );
}

function ProjectSummary({ project }: { project: ProjectView }) {
  return (
    <section className="panel project-summary">
      <h2>{project.title}</h2>
      <ProjectFacts project={project} />
    </section>
  );
}

function ProjectPanel({ project }: { project: ProjectView }) {
  return (
    <section className="panel">
      <h2>{project.title}</h2>
      <ProjectFacts project={project} />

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
