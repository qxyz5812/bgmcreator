import { ask, open } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState } from "react";

import { formatMessage, useI18n, type UiMessage } from "./i18n";
import { invalidateProjectRender } from "./audio/projectRender";
import { IssueList } from "./IssueList";
import {
  TAG_SUGGESTIONS,
  addTagToInput,
  formatConflictPrompt,
  formatDeletePrompt,
  formatTagInput,
  groupSoundSources,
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
  updateSoundSourcePresetTags,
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

type PresetTagsTarget = {
  sourceId: string;
  presetId: string;
};

type PresetTagsFailure = PresetTagsTarget & {
  issues: ValidationIssue[];
  error?: string;
};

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
  const [presetEditing, setPresetEditing] = useState<PresetTagsTarget | null>(null);
  const [presetDraft, setPresetDraft] = useState("");
  const [presetSaving, setPresetSaving] = useState<PresetTagsTarget | null>(null);
  const [presetTagsFailure, setPresetTagsFailure] = useState<PresetTagsFailure | null>(null);
  const requestRef = useRef(0);
  const previewTokenRef = useRef(0);
  const tagsTokenRef = useRef(0);
  const presetTagsTokenRef = useRef(0);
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
    tagsTokenRef.current += 1;
    setEditingId(null);
    setEditDraft("");
    setTagsFailure(null);
  }

  function discardPresetEdit() {
    presetTagsTokenRef.current += 1;
    setPresetEditing(null);
    setPresetDraft("");
    setPresetTagsFailure(null);
  }

  async function load() {
    invalidateProjectRender();
    stopPreview();
    discardTagEdit();
    discardPresetEdit();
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
    discardTagEdit();
    discardPresetEdit();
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
    discardTagEdit();
    discardPresetEdit();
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
    if (presetSaving?.sourceId === source.id) return;
    if (presetEditing?.sourceId === source.id) {
      setPresetEditing(null);
      setPresetDraft("");
    }
    if (presetTagsFailure?.sourceId === source.id) setPresetTagsFailure(null);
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
    if (savingId !== null || presetSaving !== null) return;
    discardPresetEdit();
    setEditingId(source.id);
    setEditDraft(formatTagInput(source.tags));
    setTagsFailure(null);
  }

  function startPresetEdit(source: SoundSourceSummary, presetId: string) {
    if (savingId !== null || presetSaving !== null) return;
    const preset = source.presets.find((item) => item.id === presetId);
    if (!preset) return;
    discardTagEdit();
    setPresetEditing({ sourceId: source.id, presetId });
    setPresetDraft(formatTagInput(preset.tags));
    setPresetTagsFailure(null);
  }

  async function saveTags(source: SoundSourceSummary) {
    if (savingId !== null || presetSaving !== null || controlsDisabled) return;
    const tags = parseTagInput(editDraft);
    const token = ++tagsTokenRef.current;
    setSavingId(source.id);
    setTagsFailure(null);
    try {
      const result = await updateSoundSourceTags(source.id, tags);
      if (token !== tagsTokenRef.current) return;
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
      if (token !== tagsTokenRef.current) return;
      setTagsFailure({ sourceId: source.id, issues: [], error: String(error) });
    } finally {
      setSavingId(null);
    }
  }

  async function savePresetTags(source: SoundSourceSummary, presetId: string) {
    if (savingId !== null || presetSaving !== null || controlsDisabled) return;
    const tags = parseTagInput(presetDraft);
    const token = ++presetTagsTokenRef.current;
    setPresetSaving({ sourceId: source.id, presetId });
    setPresetTagsFailure(null);
    try {
      const result = await updateSoundSourcePresetTags(source.id, presetId, tags);
      if (token !== presetTagsTokenRef.current) return;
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
                        presets: item.presets.map((preset) =>
                          preset.id === presetId ? { ...preset, tags: result.tags } : preset,
                        ),
                      }
                    : item,
                ),
              },
        );
        setPresetEditing((current) =>
          current && current.sourceId === source.id && current.presetId === presetId
            ? null
            : current,
        );
        setPresetDraft("");
      } else {
        setPresetTagsFailure({ sourceId: source.id, presetId, issues: result.issues });
      }
    } catch (error) {
      if (token !== presetTagsTokenRef.current) return;
      setPresetTagsFailure({
        sourceId: source.id,
        presetId,
        issues: [],
        error: String(error),
      });
    } finally {
      setPresetSaving(null);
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
      discardTagEdit();
      discardPresetEdit();
    };
  }, []);

  function renderSourceRow(source: SoundSourceSummary) {
    const editing = editingId === source.id;
    const saving = savingId === source.id;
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
    const selectedPresetSummary =
      selectedPreset === ""
        ? null
        : source.presets.find((preset) => preset.id === selectedPreset) ?? null;
    const presetTags = selectedPresetSummary?.tags ?? [];
    const editingPreset =
      presetEditing !== null &&
      presetEditing.sourceId === source.id &&
      presetEditing.presetId === selectedPreset;
    const savingPreset =
      presetSaving !== null &&
      presetSaving.sourceId === source.id &&
      presetSaving.presetId === selectedPreset;
    const presetFailureHere =
      presetTagsFailure !== null &&
      presetTagsFailure.sourceId === source.id &&
      presetTagsFailure.presetId === selectedPreset
        ? presetTagsFailure
        : null;
    const canEditPresetTags =
      !source.builtin && source.presets.length > 0 && selectedPreset !== "";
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
            count: source.presets.length,
          })}
        </p>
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
        {!source.builtin && !editing && (
          <div className="source-actions">
            <button
              type="button"
              onClick={() => startEdit(source)}
              disabled={controlsDisabled || savingId !== null || presetSaving !== null}
              aria-label={t("sourceEditLabel", { name: source.name })}
            >
              {t("edit")}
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
        <div className="source-preview">
          <select
            value={selectedPreset}
            onChange={(event) => changePreset(source, event.target.value)}
            disabled={
              controlsDisabled ||
              source.presets.length === 0 ||
              (editing && saving) ||
              presetSaving?.sourceId === source.id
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
        <div
          className="source-tags source-preset-tags"
          role="group"
          aria-label={t("presetTagsLabel")}
        >
          {presetTags.length === 0 ? (
            <span className="muted">{t("presetTagsEmpty")}</span>
          ) : (
            presetTags.map((tag, index) => (
              <span key={`${tag}-${index}`} className="tag-chip">
                {tag}
              </span>
            ))
          )}
        </div>
        {canEditPresetTags && !editingPreset && (
          <div className="source-actions">
            <button
              type="button"
              onClick={() => startPresetEdit(source, selectedPreset)}
              disabled={controlsDisabled || savingId !== null || presetSaving !== null}
              aria-label={t("presetTagsEditLabel", { name: source.name })}
            >
              {t("presetTagsEdit")}
            </button>
          </div>
        )}
        {canEditPresetTags && editingPreset && (
          <>
            <form
              className="source-tags-editor"
              onSubmit={(event) => {
                event.preventDefault();
                void savePresetTags(source, selectedPreset);
              }}
            >
              <input
                type="text"
                value={presetDraft}
                onChange={(event) => setPresetDraft(event.target.value)}
                disabled={controlsDisabled || savingPreset}
                aria-label={t("presetTagsInputLabel", { name: source.name })}
              />
              <button type="submit" disabled={controlsDisabled || savingPreset}>
                {savingPreset ? t("saving") : t("save")}
              </button>
              <button
                type="button"
                onClick={discardPresetEdit}
                disabled={controlsDisabled || savingPreset}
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
                    setPresetDraft((current) => addTagToInput(current, tag))
                  }
                  disabled={controlsDisabled || savingPreset}
                >
                  {tag}
                </button>
              ))}
            </div>
          </>
        )}
        {presetFailureHere && (
          <>
            <p className="error">
              {presetFailureHere.error
                ? t("presetTagsSaveError", { error: presetFailureHere.error })
                : t("presetTagsSaveFailed")}
            </p>
            {presetFailureHere.issues.length > 0 && (
              <IssueList issues={presetFailureHere.issues} />
            )}
          </>
        )}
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
  }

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
            <ul className="issues source-list">
              {groupSoundSources(list.sources).map((item) =>
                item.kind === "source" ? (
                  renderSourceRow(item.source)
                ) : (
                  <li key={`group:${item.group}`} className="source-group-item">
                    <details className="source-group">
                      <summary
                        aria-label={t("sourceGroupToggleLabel", { group: item.group })}
                      >
                        {t("sourceGroupSummary", {
                          group: item.group,
                          count: item.sources.length,
                        })}
                      </summary>
                      <ul className="issues">
                        {item.sources.map((source) => renderSourceRow(source))}
                      </ul>
                    </details>
                  </li>
                ),
              )}
            </ul>
          )}
          {list.issues.length > 0 && <IssueList issues={list.issues} />}
        </>
      )}
    </section>
  );
}
