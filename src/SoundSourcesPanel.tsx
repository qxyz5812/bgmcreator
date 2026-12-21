import { ask, open } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";

import { formatMessage, useI18n, type Translate, type UiMessage } from "./i18n";
import { invalidateProjectRender } from "./audio/projectRender";
import { IssueList } from "./IssueList";
import {
  TAG_SUGGESTIONS,
  addTagToInput,
  formatConflictPrompt,
  formatDeletePrompt,
  formatTagInput,
  initialPreset,
  parseTagInput,
  previewDataUrl,
  type TrackReference,
} from "./soundSources";
import {
  deleteSoundSource,
  importSoundSource,
  isTauri,
  listSoundSources,
  previewSoundSource,
  updateSoundSourceLicense,
  updateSoundSourceTags,
  type SoundSourceImport,
  type SoundSourceList,
  type SoundSourceSummary,
  type ValidationIssue,
} from "./tauri";

type Props = {
  /** True while exporting or a dialog runs. */
  disabled?: boolean;
  /** Current project tracks, used for delete confirmation and fallback edits. */
  tracks?: TrackReference[];
  /** Apply the undoable fallback edit to the current project. */
  onFallbackSource?: (sourceId: string) => boolean;
};

type ImportKind = "file" | "folder";

type PreviewState = {
  sourceId: string;
  preset: string;
  phase: "loading" | "playing";
};

type PreviewFailure = {
  sourceId: string;
  issues: ValidationIssue[];
  error?: string;
};

type TagsFailure = {
  sourceId: string;
  issues: ValidationIssue[];
  error?: string;
};

type LicenseDraft = {
  name: string;
  url: string;
  attribution: string;
  commercial_use: string;
};

const EMPTY_LICENSE_DRAFT: LicenseDraft = {
  name: "",
  url: "",
  attribution: "",
  commercial_use: "unknown",
};

type LicenseFailure = {
  sourceId: string;
  issues: ValidationIssue[];
  error?: string;
};

function licenseCommercialUse(value: string): string {
  return value === "allowed" || value === "not_allowed" || value === "unknown" ? value : "unknown";
}

function exportWarning(commercialUse: string, t: Translate): string | null {
  if (commercialUse === "not_allowed") {
    return t("commercialNotAllowed");
  }
  if (commercialUse === "unknown") {
    return t("commercialUnknown");
  }
  return null;
}

export function SoundSourcesPanel({ disabled = false, tracks = [], onFallbackSource }: Props) {
  const { t } = useI18n();
  const desktop = isTauri();
  const [list, setList] = useState<SoundSourceList | null>(null);
  const [loading, setLoading] = useState(false);
  const [importingKind, setImportingKind] = useState<ImportKind | null>(null);
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [message, setMessage] = useState<UiMessage | null>(null);
  const [actionStatus, setActionStatus] = useState<{
    ok: boolean;
    message: UiMessage;
  } | null>(null);
  const [actionIssues, setActionIssues] = useState<ValidationIssue[]>([]);
  const [selectedPresets, setSelectedPresets] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [previewFailure, setPreviewFailure] = useState<PreviewFailure | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [tagsFailure, setTagsFailure] = useState<TagsFailure | null>(null);
  const [licenseEditingId, setLicenseEditingId] = useState<string | null>(null);
  const [licenseDraft, setLicenseDraft] = useState<LicenseDraft>(EMPTY_LICENSE_DRAFT);
  const [licenseSavingId, setLicenseSavingId] = useState<string | null>(null);
  const [licenseFailure, setLicenseFailure] = useState<LicenseFailure | null>(null);
  const requestRef = useRef(0);
  const previewTokenRef = useRef(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const importing = importingKind !== null;
  const deleting = deletingId !== null;
  const confirmingDelete = confirmingDeleteId !== null;
  const controlsDisabled = disabled || loading || importing || deleting || confirmingDelete;

  function releaseAudio() {
    const audio = audioRef.current;
    if (!audio) return;
    audioRef.current = null;
    audio.onended = null;
    audio.onerror = null;
    audio.pause();
    audio.removeAttribute("src");
  }

  function stopPreview() {
    previewTokenRef.current += 1;
    releaseAudio();
    setPreview(null);
    setPreviewFailure(null);
  }

  function discardTagEdit() {
    setEditingId(null);
    setEditDraft("");
    setTagsFailure(null);
  }

  function discardLicenseEdit() {
    setLicenseEditingId(null);
    setLicenseDraft(EMPTY_LICENSE_DRAFT);
    setLicenseFailure(null);
  }

  function discardEdit() {
    discardTagEdit();
    discardLicenseEdit();
  }

  async function load() {
    invalidateProjectRender();
    stopPreview();
    discardEdit();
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

  async function handleImportOutcome(
    path: string,
    result: SoundSourceImport,
    allowConflictPrompt: boolean,
  ): Promise<void> {
    if (result.ok) {
      setActionIssues([]);
      setActionStatus({ ok: true, message: { key: "soundSourcesImportSucceeded" } });
      await load();
      return;
    }
    if (allowConflictPrompt && result.conflicts.length > 0) {
      const confirmed = await ask(formatConflictPrompt(result.conflicts, t), {
        title: t("soundSourcesOverwriteTitle"),
        kind: "warning",
      });
      if (!confirmed) return;
      const retried = await importSoundSource(path, true);
      await handleImportOutcome(path, retried, false);
      return;
    }
    setActionIssues(result.issues);
    setActionStatus({ ok: false, message: { key: "soundSourcesImportFailed" } });
    if (result.imported.length > 0) await load();
  }

  async function importSource(kind: ImportKind) {
    if (importing || deleting) return;
    stopPreview();
    discardEdit();
    setImportingKind(kind);
    try {
      const selected =
        kind === "file"
          ? await open({
              multiple: false,
              directory: false,
              filters: [{ name: t("soundSourcesFilterName"), extensions: ["zip", "sf2", "sf3"] }],
            })
          : await open({ directory: true, multiple: false });
      if (selected === null) return;
      const result = await importSoundSource(selected, false);
      await handleImportOutcome(selected, result, true);
    } catch (error) {
      setActionIssues([]);
      setActionStatus({
        ok: false,
        message: { key: "soundSourcesImportError", params: { error: String(error) } },
      });
    } finally {
      setImportingKind(null);
    }
  }

  async function deleteSource(source: SoundSourceSummary) {
    if (importing || deleting || confirmingDeleteId !== null) return;
    stopPreview();
    discardEdit();
    const affected = tracks.filter((track) => track.sourceId === source.id);
    setConfirmingDeleteId(source.id);
    try {
      const confirmed = await ask(formatDeletePrompt(source, affected, t), {
        title: t("soundSourcesDeleteTitle"),
        kind: "warning",
      });
      if (!confirmed) return;
      setConfirmingDeleteId(null);
      setDeletingId(source.id);
      const result = await deleteSoundSource(source.id);
      if (result.ok) {
        if (affected.length > 0) onFallbackSource?.(source.id);
        setActionIssues([]);
        setActionStatus({ ok: true, message: { key: "soundSourcesDeleteSucceeded" } });
        await load();
      } else {
        setActionIssues(result.issues);
        setActionStatus({ ok: false, message: { key: "soundSourcesDeleteFailed" } });
      }
    } catch (error) {
      setActionIssues([]);
      setActionStatus({
        ok: false,
        message: { key: "soundSourcesDeleteError", params: { error: String(error) } },
      });
    } finally {
      setConfirmingDeleteId(null);
      setDeletingId(null);
    }
  }

  function selectedPresetFor(source: SoundSourceSummary): string {
    const chosen = selectedPresets[source.id];
    if (chosen !== undefined && source.presets.some((preset) => preset.id === chosen)) {
      return chosen;
    }
    return initialPreset(source);
  }

  function changePreset(source: SoundSourceSummary, preset: string) {
    setSelectedPresets((current) => ({ ...current, [source.id]: preset }));
    if (preview?.sourceId === source.id) stopPreview();
  }

  async function togglePreview(source: SoundSourceSummary) {
    if (preview?.sourceId === source.id) {
      stopPreview();
      return;
    }
    const preset = selectedPresetFor(source);
    if (preset === "") return;
    previewTokenRef.current += 1;
    const token = previewTokenRef.current;
    releaseAudio();
    setPreviewFailure(null);
    setPreview({ sourceId: source.id, preset, phase: "loading" });
    try {
      const result = await previewSoundSource(source.id, preset);
      if (token !== previewTokenRef.current) return;
      if (!result.ok) {
        setPreview(null);
        setPreviewFailure({ sourceId: source.id, issues: result.issues });
        return;
      }
      const dataUrl = previewDataUrl(result.mime, result.audio_base64);
      if (dataUrl === null) {
        setPreview(null);
        setPreviewFailure({ sourceId: source.id, issues: result.issues });
        return;
      }
      const audio = new Audio(dataUrl);
      audioRef.current = audio;
      audio.onended = () => {
        if (audioRef.current !== audio) return;
        audioRef.current = null;
        setPreview((current) => (current?.sourceId === source.id ? null : current));
      };
      audio.onerror = () => {
        if (audioRef.current !== audio) return;
        releaseAudio();
        setPreview(null);
        setPreviewFailure({ sourceId: source.id, issues: result.issues });
      };
      setPreview({ sourceId: source.id, preset, phase: "playing" });
      try {
        await audio.play();
      } catch {
        if (token === previewTokenRef.current && audioRef.current === audio) {
          releaseAudio();
          setPreview(null);
          setPreviewFailure({ sourceId: source.id, issues: [] });
        }
      }
    } catch (error) {
      if (token !== previewTokenRef.current) return;
      setPreview(null);
      setPreviewFailure({ sourceId: source.id, issues: [], error: String(error) });
    }
  }

  function startEdit(source: SoundSourceSummary) {
    if (savingId !== null || licenseSavingId !== null) return;
    discardLicenseEdit();
    setEditingId(source.id);
    setEditDraft(formatTagInput(source.tags));
    setTagsFailure(null);
  }

  async function saveTags(source: SoundSourceSummary) {
    if (savingId !== null || licenseSavingId !== null || controlsDisabled) return;
    const tags = parseTagInput(editDraft);
    setSavingId(source.id);
    setTagsFailure(null);
    try {
      const result = await updateSoundSourceTags(source.id, tags);
      if (result.ok) {
        setList((current) =>
          current === null
            ? current
            : {
                ...current,
                sources: current.sources.map((item) =>
                  item.id === source.id ? { ...item, tags: result.tags } : item,
                ),
              },
        );
        setEditingId((current) => (current === source.id ? null : current));
        setEditDraft("");
      } else {
        setTagsFailure({ sourceId: source.id, issues: result.issues });
      }
    } catch (error) {
      setTagsFailure({ sourceId: source.id, issues: [], error: String(error) });
    } finally {
      setSavingId(null);
    }
  }

  function startLicenseEdit(source: SoundSourceSummary) {
    if (savingId !== null || licenseSavingId !== null) return;
    discardTagEdit();
    setLicenseEditingId(source.id);
    setLicenseDraft({
      name: source.license_name,
      url: source.license_url,
      attribution: source.license_attribution,
      commercial_use: licenseCommercialUse(source.commercial_use),
    });
    setLicenseFailure(null);
  }

  async function saveLicense(source: SoundSourceSummary) {
    if (licenseSavingId !== null || savingId !== null || controlsDisabled) return;
    setLicenseSavingId(source.id);
    setLicenseFailure(null);
    try {
      const result = await updateSoundSourceLicense(source.id, {
        name: licenseDraft.name,
        url: licenseDraft.url,
        attribution: licenseDraft.attribution,
        commercial_use: licenseDraft.commercial_use,
      });
      if (result.ok) {
        setList((current) =>
          current === null
            ? current
            : {
                ...current,
                sources: current.sources.map((item) =>
                  item.id === source.id
                    ? {
                        ...item,
                        license_name: result.license_name,
                        license_url: result.license_url,
                        license_attribution: result.license_attribution,
                        commercial_use: result.commercial_use,
                      }
                    : item,
                ),
              },
        );
        setLicenseEditingId((current) => (current === source.id ? null : current));
        setLicenseDraft(EMPTY_LICENSE_DRAFT);
      } else {
        setLicenseFailure({ sourceId: source.id, issues: result.issues });
      }
    } catch (error) {
      setLicenseFailure({ sourceId: source.id, issues: [], error: String(error) });
    } finally {
      setLicenseSavingId(null);
    }
  }

  useEffect(() => {
    if (desktop) void load();
    // Refresh re-reads the app-level sound source library directory.
  }, [desktop]);

  useEffect(() => {
    if (!disabled) return;
    stopPreview();
  }, [disabled]);

  useEffect(() => {
    return () => {
      previewTokenRef.current += 1;
      releaseAudio();
      discardEdit();
    };
  }, []);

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
        <button onClick={() => void load()} disabled={controlsDisabled}>
          {loading ? t("refreshing") : t("refresh")}
        </button>
        <button onClick={() => void importSource("file")} disabled={controlsDisabled}>
          {importingKind === "file" ? t("importing") : t("soundSourcesImportFile")}
        </button>
        <button onClick={() => void importSource("folder")} disabled={controlsDisabled}>
          {importingKind === "folder" ? t("importing") : t("soundSourcesImportFolder")}
        </button>
      </div>
      {message && <p className="error">{formatMessage(t, message)}</p>}
      {actionStatus && (
        <p className={actionStatus.ok ? "ok" : "error"}>
          {formatMessage(t, actionStatus.message)}
        </p>
      )}
      {actionIssues.length > 0 && <IssueList issues={actionIssues} />}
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
                const editing = editingId === source.id;
                const saving = savingId === source.id;
                const editingLicense = licenseEditingId === source.id;
                const savingLicense = licenseSavingId === source.id;
                const savingAny = savingId !== null || licenseSavingId !== null;
                const licenseFailureHere =
                  licenseFailure?.sourceId === source.id ? licenseFailure : null;
                const selectedPreset = selectedPresetFor(source);
                const previewDisabled = controlsDisabled || source.presets.length === 0;
                const activePreview = preview?.sourceId === source.id ? preview : null;
                const previewLabel =
                  activePreview?.phase === "loading"
                    ? t("sourcePreviewingLabel", { name: source.name })
                    : activePreview?.phase === "playing"
                      ? t("sourceStopLabel", { name: source.name })
                      : t("sourcePreviewLabel", { name: source.name });
                const previewFailureHere =
                  previewFailure?.sourceId === source.id ? previewFailure : null;
                const tagsFailureHere = tagsFailure?.sourceId === source.id ? tagsFailure : null;
                return (
                  <li key={source.id}>
                    <strong>{source.name}</strong>{" "}
                    <span className="path">{source.id}</span>
                    {source.builtin && (
                      <span className="muted"> · {t("sourceBuiltin")}</span>
                    )}
                    {!source.builtin && (
                      <>
                        {" "}
                        <button
                          type="button"
                          onClick={() => void deleteSource(source)}
                          disabled={controlsDisabled}
                          aria-label={t("sourceDeleteLabel", { name: source.name })}
                        >
                          {deletingId === source.id ? t("deleting") : t("delete")}
                        </button>
                      </>
                    )}
                    <p className="muted">
                      {t("sourceMeta", {
                        type: source.type,
                        version: source.version || t("unknownValue"),
                        license: source.license_name || t("unknownValue"),
                        commercial: source.commercial_use || t("unknownValue"),
                        count: source.presets.length,
                      })}
                    </p>
                    {warning && <p className="error">{warning}</p>}
                    <div className="source-tags">
                      {source.tags.length === 0 ? (
                        <span className="muted">{t("soundSourceTagsEmpty")}</span>
                      ) : (
                        source.tags.map((tag) => (
                          <span key={tag} className="tag-chip">
                            {tag}
                          </span>
                        ))
                      )}
                    </div>
                    {!source.builtin && !editing && !editingLicense && (
                      <div className="source-actions">
                        <button
                          type="button"
                          onClick={() => startEdit(source)}
                          disabled={controlsDisabled || savingAny}
                          aria-label={t("sourceEditLabel", { name: source.name })}
                        >
                          {t("edit")}
                        </button>
                        <button
                          type="button"
                          onClick={() => startLicenseEdit(source)}
                          disabled={controlsDisabled || savingAny}
                          aria-label={t("sourceEditLicenseLabel", { name: source.name })}
                        >
                          {t("editLicense")}
                        </button>
                      </div>
                    )}
                    {!source.builtin && editing && (
                      <>
                        <form
                          className="source-tags-editor"
                          onSubmit={(event) => {
                            event.preventDefault();
                            void saveTags(source);
                          }}
                        >
                          <input
                            type="text"
                            value={editDraft}
                            onChange={(event) => setEditDraft(event.target.value)}
                            disabled={controlsDisabled || saving}
                            aria-label={t("sourceTagsInputLabel", { name: source.name })}
                          />
                          <button
                            type="submit"
                            disabled={controlsDisabled || saving}
                          >
                            {saving ? t("saving") : t("save")}
                          </button>
                          <button
                            type="button"
                            onClick={discardTagEdit}
                            disabled={controlsDisabled || saving}
                          >
                            {t("cancel")}
                          </button>
                        </form>
                        <div
                          className="source-tag-suggestions"
                          role="group"
                          aria-label={t("tagSuggestions")}
                        >
                          <span className="muted">{t("tagSuggestions")}</span>
                          {TAG_SUGGESTIONS.map((tag) => (
                            <button
                              key={tag}
                              type="button"
                              onClick={() =>
                                setEditDraft((current) => addTagToInput(current, tag))
                              }
                              disabled={controlsDisabled || saving}
                            >
                              {tag}
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                    {tagsFailureHere && (
                      <>
                        <p className="error">
                          {tagsFailureHere.error
                            ? t("soundSourceTagsSaveError", { error: tagsFailureHere.error })
                            : t("soundSourceTagsSaveFailed")}
                        </p>
                        {tagsFailureHere.issues.length > 0 && (
                          <IssueList issues={tagsFailureHere.issues} />
                        )}
                      </>
                    )}
                    {!source.builtin && editingLicense && (
                      <form
                        className="source-license-editor"
                        onSubmit={(event) => {
                          event.preventDefault();
                          void saveLicense(source);
                        }}
                      >
                        <label>
                          {t("licenseNameLabel")}
                          <input
                            type="text"
                            value={licenseDraft.name}
                            onChange={(event) =>
                              setLicenseDraft((current) => ({
                                ...current,
                                name: event.target.value,
                              }))
                            }
                            disabled={controlsDisabled || savingLicense}
                            required
                          />
                        </label>
                        <label>
                          {t("licenseUrlLabel")}
                          <input
                            type="text"
                            value={licenseDraft.url}
                            onChange={(event) =>
                              setLicenseDraft((current) => ({
                                ...current,
                                url: event.target.value,
                              }))
                            }
                            disabled={controlsDisabled || savingLicense}
                          />
                        </label>
                        <label>
                          {t("licenseAttributionLabel")}
                          <textarea
                            value={licenseDraft.attribution}
                            onChange={(event) =>
                              setLicenseDraft((current) => ({
                                ...current,
                                attribution: event.target.value,
                              }))
                            }
                            disabled={controlsDisabled || savingLicense}
                            rows={2}
                          />
                        </label>
                        <label>
                          {t("licenseCommercialUseLabel")}
                          <select
                            value={licenseDraft.commercial_use}
                            onChange={(event) =>
                              setLicenseDraft((current) => ({
                                ...current,
                                commercial_use: event.target.value,
                              }))
                            }
                            disabled={controlsDisabled || savingLicense}
                          >
                            <option value="allowed">{t("commercialUseAllowed")}</option>
                            <option value="not_allowed">{t("commercialUseNotAllowed")}</option>
                            <option value="unknown">{t("commercialUseUnknownOption")}</option>
                          </select>
                        </label>
                        <div className="source-actions">
                          <button type="submit" disabled={controlsDisabled || savingLicense}>
                            {savingLicense ? t("saving") : t("save")}
                          </button>
                          <button
                            type="button"
                            onClick={discardLicenseEdit}
                            disabled={controlsDisabled || savingLicense}
                          >
                            {t("cancel")}
                          </button>
                        </div>
                      </form>
                    )}
                    {licenseFailureHere && (
                      <>
                        <p className="error">
                          {licenseFailureHere.error
                            ? t("sourceLicenseSaveError", { error: licenseFailureHere.error })
                            : t("sourceLicenseSaveFailed")}
                        </p>
                        {licenseFailureHere.issues.length > 0 && (
                          <IssueList issues={licenseFailureHere.issues} />
                        )}
                      </>
                    )}
                    <div className="source-preview">
                      <select
                        value={selectedPreset}
                        onChange={(event) => changePreset(source, event.target.value)}
                        disabled={
                          controlsDisabled ||
                          source.presets.length === 0 ||
                          (editing && saving) ||
                          (editingLicense && savingLicense)
                        }
                        aria-label={t("sourcePresetLabel", { name: source.name })}
                      >
                        {source.presets.map((preset) => (
                          <option key={preset.id} value={preset.id}>
                            {preset.name || preset.id}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => void togglePreview(source)}
                        disabled={previewDisabled}
                        aria-label={previewLabel}
                      >
                        {activePreview?.phase === "loading"
                          ? t("previewing")
                          : activePreview?.phase === "playing"
                            ? t("stop")
                            : t("preview")}
                      </button>
                    </div>
                    {previewFailureHere && (
                      <>
                        <p className="error">
                          {previewFailureHere.error
                            ? t("soundSourcePreviewError", { error: previewFailureHere.error })
                            : t("soundSourcePreviewFailed")}
                        </p>
                        {previewFailureHere.issues.length > 0 && (
                          <IssueList issues={previewFailureHere.issues} />
                        )}
                      </>
                    )}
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
