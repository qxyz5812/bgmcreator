import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";

import demo from "../crates/music-core/tests/fixtures/demo.json";
import { AiCreatePanel } from "./ai/AiCreatePanel";
import { AiModifyPanel } from "./ai/AiModifyPanel";
import type { SelectedNotesContext } from "./ai/selectionContext";
import {
  loadProviderSettings,
  saveProviderSettings,
  type AiProviderSettings,
} from "./ai/provider";
import { AiSettingsPanel } from "./AiSettingsPanel";
import { exportMidi, exportProject, exportStems } from "./audio/export";
import { exportFileMime, exportFmodPack } from "./audio/fmodPack";
import { ExportBlockedError } from "./audio/projectRender";
import { defaultTrackSettings } from "./audio/schedule";
import { Editor, type EditorHandle } from "./editor/Editor";
import { createHistory, record, redo, undo } from "./history";
import { IssueList } from "./IssueList";
import {
  formatMessage,
  isLanguage,
  useI18n,
  type Translate,
  type TranslationKey,
  type UiMessage,
} from "./i18n";
import { VersionsPanel } from "./VersionsPanel";
import { SoundSourcesPanel } from "./SoundSourcesPanel";
import {
  applyProjectToJson,
  barTicks,
  findUnparsedNoteTracks,
  parseProject,
  stampUpdatedAt,
  type ProjectPatch,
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

const TABS: Array<{ id: Tab; label: TranslationKey }> = [
  { id: "edit", label: "tabEdit" },
  { id: "ai-create", label: "tabAiCreate" },
  { id: "ai-modify", label: "tabAiModify" },
  { id: "sounds", label: "tabSounds" },
  { id: "versions", label: "tabVersions" },
  { id: "settings", label: "tabSettings" },
  { id: "project", label: "tabProject" },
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
  const { language, setLanguage, t } = useI18n();
  const [history, setHistory] = useState(() => createHistory(demoJson));
  const [report, setReport] = useState<ValidationReport | null>(null);
  const [status, setStatus] = useState<UiMessage>({ key: "statusDemoLoaded" });
  const [loadNonce, setLoadNonce] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportIssues, setExportIssues] = useState<ValidationIssue[]>([]);
  const [exportWarnings, setExportWarnings] = useState<ValidationIssue[]>([]);
  const [manifestFile, setManifestFile] = useState<{ name: string; json: string } | null>(null);
  const [creditsFile, setCreditsFile] = useState<{ name: string; json: string } | null>(null);
  const [stemFiles, setStemFiles] = useState<Array<{ name: string; blob: Blob }> | null>(null);
  const [fmodFiles, setFmodFiles] = useState<Array<{ name: string; blob: Blob }> | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const editorRef = useRef<EditorHandle>(null);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const dialogBusy = useRef(false);
  const [busy, setBusy] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>("edit");
  const [provider, setProvider] = useState<AiProviderSettings>(() => loadProviderSettings());
  const [modifyInstruction, setModifyInstruction] = useState("");
  const [selectedNotesContext, setSelectedNotesContext] =
    useState<SelectedNotesContext | null>(null);
  const [aiNotice, setAiNotice] = useState<{ summary: string; warnings: number } | null>(null);
  const jsonText = history.present;
  const parsed = useMemo(() => parseProject(jsonText), [jsonText]);
  const invalidNoteTracks = useMemo(
    () => (parsed.project ? findUnparsedNoteTracks(jsonText, parsed.project) : []),
    [jsonText, parsed],
  );
  const desktop = isTauri();

  // Keep native menus only where users paste keys/JSON; suppress them everywhere else.
  function handleContextMenu(event: ReactMouseEvent<HTMLElement>) {
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
    ) {
      return;
    }
    event.preventDefault();
  }

  // dirty: AI-loaded projects are not on disk yet, so they start unsaved.
  // Reset history for a new project; AI loads stay undoable because they modify the open project.
  function loadProjectText(
    text: string,
    nextStatus: UiMessage,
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
    setSelectedNotesContext(null);
    setManifestFile(null);
    setCreditsFile(null);
    setStemFiles(null);
    setFmodFiles(null);
    setAiNotice(null);
    setExportIssues([]);
    setExportWarnings([]);
    return true;
  }

  const handleSelectionChange = useCallback(
    (context: SelectedNotesContext | null) => setSelectedNotesContext(context),
    [],
  );

  function updateProvider(next: AiProviderSettings) {
    setProvider(next);
    saveProviderSettings(next);
  }

  function loadDemo() {
    loadProjectText(demoJson, { key: "statusDemoLoaded" });
  }

  async function openFile(file: File | undefined) {
    if (!file || exporting || dialogBusy.current) return;
    try {
      loadProjectText(await file.text(), { key: "statusLoaded", params: { name: file.name } });
    } catch (error) {
      setStatus({ key: "statusReadFailed", params: { error: String(error) } });
    }
  }

  async function openNative() {
    if (exporting || dialogBusy.current) return;
    dialogBusy.current = true;
    setBusy(true);
    try {
      const opened = await openProjectFile();
      if (opened === null) {
        setStatus({ key: "statusOpenCanceled" });
        return;
      }
      dialogBusy.current = false;
      setBusy(false);
      loadProjectText(opened.text, { key: "statusLoaded", params: { name: opened.name } });
    } catch (error) {
      setStatus({ key: "statusOpenFailed", params: { error: String(error) } });
    } finally {
      dialogBusy.current = false;
      setBusy(false);
    }
  }

  function loadAiProject(text: string) {
    loadProjectText(text, { key: "statusAiProjectLoaded" }, true, "record");
  }

  function loadModifiedProject(text: string, summary: string, warnings: number) {
    if (!loadProjectText(text, { key: "statusAiModificationApplied" }, true, "record")) return;
    setAiNotice({ summary, warnings });
    setActiveTab("edit");
  }

  function restoreVersion(text: string) {
    loadProjectText(text, { key: "statusVersionRestored" }, true, "record");
  }

  function applyEdit(patch: ProjectPatch): boolean {
    const next = applyProjectToJson(jsonText, patch);
    if (next === null) {
      setStatus({ key: "statusEditRejected" });
      return false;
    }
    if (next === jsonText) return true; // no-op edit: keep the project clean
    setHistory(record(history, next));
    setReport(null);
    setStatus({ key: "statusProjectEdited" });
    setDirty(true);
    setAiNotice(null);
    return true;
  }

  function undoEdit() {
    if (exporting || busy || history.past.length === 0) return;
    setHistory(undo(history));
    setReport(null);
    setStatus({ key: "statusUndidEdit" });
    setDirty(true);
    setAiNotice(null);
  }

  function redoEdit() {
    if (exporting || busy || history.future.length === 0) return;
    setHistory(redo(history));
    setReport(null);
    setStatus({ key: "statusRedidEdit" });
    setDirty(true);
    setAiNotice(null);
  }

  async function validate() {
    if (!desktop) {
      setStatus({ key: "statusValidateDesktopOnly" });
      return;
    }
    try {
      const next = await validateJson(jsonText);
      setReport(next);
      setStatus({ key: next.valid ? "statusProjectValid" : "statusProjectHasErrors" });
      setActiveTab("project");
    } catch (error) {
      setStatus({ key: "statusValidationFailed", params: { error: String(error) } });
    }
  }

  async function save() {
    if (exporting || dialogBusy.current) return;
    const stamped = stampUpdatedAt(jsonText);
    if (stamped === null) {
      setStatus({ key: "statusCannotSave" });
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
      setStatus({ key: "statusDownloadStarted" });
      setDirty(false);
      return;
    }
    dialogBusy.current = true;
    setBusy(true);
    try {
      const saved = await saveProjectFile(stamped, `${parsed.project?.id || "project"}.json`);
      if (saved === null) {
        setStatus({ key: "statusSaveCanceled" });
        return;
      }
      setReport(saved.report);
      if (saved.report.errors.length > 0) {
        setStatus({ key: "statusProjectHasErrors" });
        return;
      }
      // Saving only refreshes updated_at; it is not an undoable edit.
      setHistory({ ...history, present: stamped });
      setDirty(false);
      setStatus({ key: "statusSaved", params: { path: saved.path } });
    } catch (error) {
      setStatus({ key: "statusSaveFailed", params: { error: String(error) } });
    } finally {
      dialogBusy.current = false;
      setBusy(false);
    }
  }

  async function exportWav() {
    const project = parsed.project;
    if (!project || exporting || dialogBusy.current) return;
    setExporting(true);
    setExportIssues([]);
    setExportWarnings([]);
    try {
      let dir: string | null = null;
      if (desktop) {
        setStatus({ key: "statusChooseExportDir" });
        dir = await pickExportDirectory();
        if (dir === null) {
          setStatus({ key: "statusExportCanceled" });
          return;
        }
      }
      setStatus({ key: "statusRendering" });
      // Let the disabled button and status paint before the offline render blocks.
      await new Promise((resolve) => setTimeout(resolve, 0));
      editorRef.current?.stop();
      const settings = editorRef.current?.trackSettings() ?? defaultTrackSettings(project);
      const result = await exportProject(project, settings);
      if (dir !== null) {
        await writeExportFiles(dir, [
          { name: result.wavFile, data: result.wav },
          exportFile(result.manifestFile, result.manifestJson),
          exportFile(result.creditsFile, result.creditsJson),
        ]);
        setStatus({
          key: "statusExportedToDir",
          params: {
            files: `${result.wavFile} + ${result.manifestFile} + ${result.creditsFile}`,
            dir,
          },
        });
      } else {
        downloadBlob(new Blob([result.wav], { type: "audio/wav" }), result.wavFile);
        // Browsers may allow only one automatic download; give the WAV a head start
        // and keep the manifest and credits reachable as manual buttons below.
        await new Promise((resolve) => setTimeout(resolve, 100));
        downloadBlob(
          new Blob([result.manifestJson], { type: "application/json" }),
          result.manifestFile,
        );
        await new Promise((resolve) => setTimeout(resolve, 100));
        downloadBlob(
          new Blob([result.creditsJson], { type: "application/json" }),
          result.creditsFile,
        );
        setManifestFile({ name: result.manifestFile, json: result.manifestJson });
        setCreditsFile({ name: result.creditsFile, json: result.creditsJson });
        setStatus({
          key: "statusExported",
          params: {
            files: `${result.wavFile} + ${result.manifestFile} + ${result.creditsFile}`,
          },
        });
      }
      if (result.warnings.length > 0) setExportWarnings(result.warnings);
    } catch (error) {
      if (error instanceof ExportBlockedError) setExportIssues(error.issues);
      setStatus({
        key: "statusExportFailed",
        params: { error: error instanceof Error ? error.message : String(error) },
      });
    } finally {
      setExporting(false);
    }
  }

  async function exportStemPackage() {
    const project = parsed.project;
    if (!project || exporting || dialogBusy.current) return;
    setExporting(true);
    setStemFiles(null);
    setExportIssues([]);
    setExportWarnings([]);
    try {
      let dir: string | null = null;
      if (desktop) {
        setStatus({ key: "statusChooseExportDir" });
        dir = await pickExportDirectory();
        if (dir === null) {
          setStatus({ key: "statusExportCanceled" });
          return;
        }
      }
      setStatus({ key: "statusRenderingStems" });
      // Let the disabled buttons and status paint before the offline render blocks.
      await new Promise((resolve) => setTimeout(resolve, 0));
      editorRef.current?.stop();
      const result = await exportStems(project, {
        onProgress: (done, total) =>
          setStatus({ key: "statusRenderingStemsProgress", params: { done, total } }),
      });
      if (dir !== null) {
        await writeExportFiles(dir, [
          ...result.stems.map((stem) => ({ name: stem.file, data: stem.wav })),
          exportFile(result.manifestFile, result.manifestJson),
          exportFile(result.creditsFile, result.creditsJson),
        ]);
        setStatus({
          key: "statusStemsExportedToDir",
          params: {
            manifest: result.manifestFile,
            count: result.stems.length,
            credits: result.creditsFile,
            dir,
          },
        });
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
          {
            name: result.creditsFile,
            blob: new Blob([result.creditsJson], { type: "application/json" }),
          },
        ];
        // Browsers may allow only one automatic download; keep every file as a
        // manual button below so nothing is lost when the rest are blocked.
        for (const file of files) {
          downloadBlob(file.blob, file.name);
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        setStemFiles(files);
        setStatus({
          key: "statusStemsExported",
          params: {
            manifest: result.manifestFile,
            count: result.stems.length,
            credits: result.creditsFile,
          },
        });
      }
      if (result.warnings.length > 0) setExportWarnings(result.warnings);
    } catch (error) {
      if (error instanceof ExportBlockedError) setExportIssues(error.issues);
      setStatus({
        key: "statusExportFailed",
        params: { error: error instanceof Error ? error.message : String(error) },
      });
    } finally {
      setExporting(false);
    }
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let nextIndex: number | null = null;
    if (event.key === "ArrowLeft") nextIndex = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === "ArrowRight") nextIndex = (index + 1) % TABS.length;
    else if (event.key === "Home") nextIndex = 0;
    else if (event.key === "End") nextIndex = TABS.length - 1;
    if (nextIndex === null) return;
    event.preventDefault();
    setActiveTab(TABS[nextIndex].id);
    tabRefs.current[nextIndex]?.focus();
  }

  async function exportMidiFile() {
    const project = parsed.project;
    if (!project || exporting || dialogBusy.current) return;
    setExporting(true);
    setExportIssues([]);
    setExportWarnings([]);
    try {
      let dir: string | null = null;
      if (desktop) {
        setStatus({ key: "statusChooseExportDir" });
        dir = await pickExportDirectory();
        if (dir === null) {
          setStatus({ key: "statusExportCanceled" });
          return;
        }
      }
      const result = exportMidi(project);
      if (dir !== null) {
        await writeExportFiles(dir, [{ name: result.file, data: result.midi }]);
        setStatus({ key: "statusExportedToDir", params: { files: result.file, dir } });
      } else {
        downloadBlob(new Blob([result.midi], { type: "audio/midi" }), result.file);
        setStatus({ key: "statusExported", params: { files: result.file } });
      }
    } catch (error) {
      setStatus({
        key: "statusExportFailed",
        params: { error: error instanceof Error ? error.message : String(error) },
      });
    } finally {
      setExporting(false);
    }
  }

  async function exportFmodPackage() {
    const project = parsed.project;
    if (!project || exporting || dialogBusy.current) return;
    setExporting(true);
    setFmodFiles(null);
    setExportIssues([]);
    setExportWarnings([]);
    try {
      let dir: string | null = null;
      if (desktop) {
        setStatus({ key: "statusChooseExportDir" });
        dir = await pickExportDirectory();
        if (dir === null) {
          setStatus({ key: "statusExportCanceled" });
          return;
        }
      }
      editorRef.current?.stop();
      setStatus({ key: "statusRenderingFmod" });
      // Let the disabled buttons and status paint before the offline render blocks.
      await new Promise((resolve) => setTimeout(resolve, 0));
      const result = await exportFmodPack(project, {
        onProgress: (done, total) =>
          setStatus({ key: "statusRenderingStemsProgress", params: { done, total } }),
      });
      if (dir !== null) {
        await writeExportFiles(dir, result.files);
        setStatus({
          key: "statusFmodExportedToDir",
          params: { count: result.files.length, dir },
        });
      } else {
        const files = result.files.map((file) => ({
          name: file.name,
          blob: new Blob([file.data], { type: exportFileMime(file.name) }),
        }));
        // Browsers may allow only one automatic download; keep every file as a
        // manual button below so nothing is lost when the rest are blocked.
        for (const file of files) {
          downloadBlob(file.blob, file.name);
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        setFmodFiles(files);
        setStatus({ key: "statusFmodExported", params: { count: result.files.length } });
      }
      if (result.warnings.length > 0) setExportWarnings(result.warnings);
    } catch (error) {
      if (error instanceof ExportBlockedError) setExportIssues(error.issues);
      setStatus({
        key: "statusExportFailed",
        params: { error: error instanceof Error ? error.message : String(error) },
      });
    } finally {
      setExporting(false);
    }
  }

  return (
    <main className="app" onContextMenu={handleContextMenu}>
      <header>
        <div className="header-top">
          <div>
            <h1>BGM Tools</h1>
            <p className="subtitle">{t("subtitle")}</p>
          </div>
          <label className="language-select">
            <span>{t("language")}</span>
            <select
              aria-label={t("language")}
              value={language}
              onChange={(event) => {
                const next = event.target.value;
                if (isLanguage(next)) setLanguage(next);
              }}
            >
              <option value="en">English</option>
              <option value="zh-Hans">简体中文</option>
              <option value="zh-Hant">繁體中文</option>
            </select>
          </label>
        </div>
        <div className="toolbar">
          <button onClick={loadDemo} disabled={exporting || busy}>
            {t("loadDemo")}
          </button>
          <button
            onClick={() => (desktop ? void openNative() : fileInput.current?.click())}
            disabled={exporting || busy}
          >
            {t("openJson")}
          </button>
          <button onClick={undoEdit} disabled={exporting || busy || history.past.length === 0}>
            {t("undo")}
          </button>
          <button onClick={redoEdit} disabled={exporting || busy || history.future.length === 0}>
            {t("redo")}
          </button>
          <button onClick={validate} disabled={busy}>
            {t("validate")}
          </button>
          <button onClick={() => void save()} disabled={exporting || busy}>
            {t("saveJson")}
          </button>
          <button
            onClick={() => void exportWav()}
            disabled={exporting || busy || !parsed.project}
            title={t("exportWavTitle")}
          >
            {exporting ? t("exporting") : t("exportWav")}
          </button>
          <button
            onClick={() => void exportStemPackage()}
            disabled={exporting || busy || !parsed.project}
            title={t("exportStemsTitle")}
          >
            {exporting ? t("exporting") : t("exportStems")}
          </button>
          <button
            onClick={() => void exportMidiFile()}
            disabled={exporting || busy || !parsed.project}
            title={t("exportMidiTitle")}
          >
            {exporting ? t("exporting") : t("exportMidi")}
          </button>
          <button
            onClick={() => void exportFmodPackage()}
            disabled={exporting || busy || !parsed.project}
            title={t("exportFmodTitle")}
          >
            {exporting ? t("exporting") : t("exportFmod")}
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
          {formatMessage(t, status)}
          {dirty && <span className="dirty"> · {t("unsavedChanges")}</span>}
        </p>
        {exportIssues.length > 0 && (
          <IssueList title={t("errorsHeading")} issues={exportIssues} />
        )}
        {exportWarnings.length > 0 && (
          <IssueList title={t("warningsHeading")} issues={exportWarnings} />
        )}
        {manifestFile && (
          <p className="status">
            {t("manifestLabel")}
            <button
              onClick={() =>
                downloadBlob(
                  new Blob([manifestFile.json], { type: "application/json" }),
                  manifestFile.name,
                )
              }
            >
              {t("downloadFile", { name: manifestFile.name })}
            </button>
          </p>
        )}
        {creditsFile && (
          <p className="status">
            {t("creditsLabel")}
            <button
              onClick={() =>
                downloadBlob(
                  new Blob([creditsFile.json], { type: "application/json" }),
                  creditsFile.name,
                )
              }
            >
              {t("downloadFile", { name: creditsFile.name })}
            </button>
          </p>
        )}
        {stemFiles && (
          <p className="status">
            {t("stemsLabel")}
            {stemFiles.map((file) => (
              <button key={file.name} onClick={() => downloadBlob(file.blob, file.name)}>
                {t("downloadFile", { name: file.name })}
              </button>
            ))}
          </p>
        )}
        {fmodFiles && (
          <p className="status">
            {t("fmodLabel")}
            {fmodFiles.map((file) => (
              <button key={file.name} onClick={() => downloadBlob(file.blob, file.name)}>
                {t("downloadFile", { name: file.name })}
              </button>
            ))}
          </p>
        )}
        {!desktop && <p className="notice">{t("browserNotice")}</p>}
      </header>

      <div className="tabs" role="tablist" aria-label={t("pages")}>
        {TABS.map((tab, index) => (
          <button
            key={tab.id}
            ref={(element) => {
              tabRefs.current[index] = element;
            }}
            type="button"
            role="tab"
            id={`tab-${tab.id}`}
            aria-selected={activeTab === tab.id}
            aria-controls={`panel-${tab.id}`}
            tabIndex={activeTab === tab.id ? 0 : -1}
            className={activeTab === tab.id ? "tab active" : "tab"}
            onClick={() => setActiveTab(tab.id)}
            onKeyDown={(event) => onTabKeyDown(event, index)}
          >
            {t(tab.label)}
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
              {t("aiNotice", { summary: aiNotice.summary, warnings: aiNotice.warnings })}
            </p>
            <button
              type="button"
              onClick={() => {
                undoEdit();
                setAiNotice(null);
              }}
              disabled={exporting || busy}
            >
              {t("undo")}
            </button>
            <button type="button" onClick={() => setAiNotice(null)}>
              {t("dismiss")}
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
              onSelectionChange={handleSelectionChange}
            />
          </>
        ) : (
          <section className="panel">
            <h2>{t("projectHeading")}</h2>
            <p className="error">
              {t("cannotReadProject", { error: parsed.error ?? "" })}
            </p>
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
          active={activeTab === "ai-create"}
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
          selectedNotes={selectedNotesContext}
          provider={provider}
          instruction={modifyInstruction}
          onInstructionChange={setModifyInstruction}
          onOpenSettings={() => setActiveTab("settings")}
          onLoad={loadModifiedProject}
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
        <SoundSourcesPanel
          disabled={exporting || busy}
          tracks={(parsed.project?.tracks ?? []).map((track) => ({
            id: track.id,
            name: track.name,
            sourceId: track.instrument_ref.source_id,
          }))}
          onFallbackSource={(sourceId) => applyEdit({ kind: "fallback_source", sourceId })}
        />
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
          <summary>{t("rawJson")}</summary>
          <pre>{jsonText}</pre>
        </details>
      </div>
    </main>
  );
}

function ProjectFacts({ project }: { project: ProjectView }) {
  const { t } = useI18n();
  const ticks = barTicks(project);
  const bars = ticks ? project.length_ticks / ticks : null;
  const notes = project.tracks.reduce((total, track) => total + track.notes.length, 0);

  return (
    <dl className="facts">
      <div>
        <dt>{t("factsTempo")}</dt>
        <dd>{project.tempo} BPM</dd>
      </div>
      <div>
        <dt>{t("factsTimeSignature")}</dt>
        <dd>
          {project.time_signature.numerator}/{project.time_signature.denominator}
        </dd>
      </div>
      <div>
        <dt>{t("factsKey")}</dt>
        <dd>
          {project.key.tonic} {project.key.mode}
        </dd>
      </div>
      <div>
        <dt>{t("factsLength")}</dt>
        <dd>
          {t("ticksCount", { count: project.length_ticks })}
          {bars !== null && ` · ${t("barsCount", { count: bars })}`}
        </dd>
      </div>
      <div>
        <dt>{t("factsLoop")}</dt>
        <dd>
          {project.loop
            ? `${project.loop.start_tick} → ${project.loop.end_tick}`
            : t("factsLinear")}
        </dd>
      </div>
      <div>
        <dt>{t("factsTracks")}</dt>
        <dd>
          {project.tracks.length} · {t("notesCount", { count: notes })}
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
  const { t } = useI18n();
  return (
    <section className="panel">
      <h2>{project.title}</h2>
      <ProjectFacts project={project} />

      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>{t("colTrack")}</th>
              <th>{t("colRole")}</th>
              <th>{t("colInstrument")}</th>
              <th>{t("colNotes")}</th>
              <th>{t("colMixer")}</th>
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
                <td>{mixerSummary(track, t)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function mixerSummary(track: Track, t: Translate): string {
  const mixer = track.mixer;
  if (!mixer) return t("mixerDefault");
  const parts: string[] = [];
  if (mixer.gain_db !== undefined) parts.push(`${mixer.gain_db} dB`);
  if (mixer.pan !== undefined) parts.push(t("mixerPan", { value: mixer.pan }));
  if (mixer.mute) parts.push("mute");
  if (mixer.solo) parts.push("solo");
  return parts.length > 0 ? parts.join(" · ") : t("mixerDefault");
}

function ValidationPanel({
  report,
  desktop,
}: {
  report: ValidationReport | null;
  desktop: boolean;
}) {
  const { t } = useI18n();
  return (
    <section className="panel">
      <h2>{t("validationHeading")}</h2>
      {!desktop && <p className="muted">{t("statusValidateDesktopOnly")}</p>}
      {report === null ? (
        desktop ? (
          <p className="muted">{t("validationPrompt")}</p>
        ) : null
      ) : (
        <>
          <p className={report.valid ? "ok" : "error"}>
            {report.valid
              ? t("validProject")
              : t("errorCount", { count: report.errors.length })}{" "}
            · {t("warningCount", { count: report.warnings.length })}
          </p>
          {report.errors.length > 0 && (
            <IssueList title={t("errorsHeading")} issues={report.errors} />
          )}
          {report.warnings.length > 0 && (
            <IssueList title={t("warningsHeading")} issues={report.warnings} />
          )}
        </>
      )}
    </section>
  );
}
