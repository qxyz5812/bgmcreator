import { ask } from "@tauri-apps/plugin-dialog";
import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";

import { AudioPlayer } from "../audio/player";
import { EXPORT_SAMPLE_RATE, loopSamples } from "../audio/export";
import {
  cancelPendingProjectRender,
  exportTrackWarnings,
  externalPcmMap,
  getCachedProjectRender,
  hasExternalTracks,
  invalidateProjectRender,
  isDesktopRuntime,
  loadProjectRender,
  renderCacheKey,
} from "../audio/projectRender";
import { buildSelectedNotesContext, type SelectedNotesContext } from "../ai/selectionContext";
import {
  buildSchedule,
  defaultTrackSetting,
  defaultTrackSettings,
  loopWindow,
  secondsToTicks,
  ticksToSeconds,
  trackMix,
  type TrackSetting,
} from "../audio/schedule";
import {
  barTicks,
  KEY_MODES,
  KEY_TONICS,
  type InstrumentRef,
  type ProjectPatch,
  type ProjectView,
} from "../project";
import { useI18n } from "../i18n";
import { IssueList } from "../IssueList";
import {
  isTauri,
  listSoundSources,
  type ProjectRenderResult,
  type ValidationIssue,
} from "../tauri";
import {
  addBarPatch,
  addTrackPatch,
  deleteNotesPatch,
  removeBarPatch,
  setInstrumentPatch,
  setKeyPatch,
  type NewTrackInput,
  type NoteSelection,
} from "./edit";
import { flattenInstrumentOptions, type InstrumentOption } from "./instruments";
import { Inspector } from "./Inspector";
import { PianoRoll } from "./PianoRoll";
import { TrackPanel } from "./TrackPanel";
import { barBeat } from "./view";

/** Session playback/mixer state the shell needs for an export. */
export type EditorHandle = {
  stop: () => void;
  trackSettings: () => Record<string, TrackSetting>;
};

type Props = {
  project: ProjectView;
  /** Incremented by the shell on Load demo / Open JSON; resets session state, not edits. */
  resetKey: number;
  /** False when the raw JSON has notes the view could not parse. */
  editable: boolean;
  /** False while the Edit tab is hidden; key handlers must stand down then. */
  active: boolean;
  onEdit: (patch: ProjectPatch) => boolean;
  /** Switch the shell to the AI Modify page. */
  onOpenAiModify: () => void;
  /** Switch to AI Modify with the given instruction prefill. */
  onModifyNoteWithAi: (instruction: string) => void;
  /** Reports the active-track selected-notes context for AI Modify; null when none. */
  onSelectionChange?: (context: SelectedNotesContext | null) => void;
  ref?: Ref<EditorHandle>;
};

export const SNAP_OPTIONS = [4, 8, 12, 16];

/** Ticks per snap step; 1/12 is the triplet (1/3 beat) grid. */
export function snapTicks(ppq: number, snap: number): number {
  return Math.max(1, Math.round((ppq * 4) / snap));
}

/** Keep an unknown current key value selectable instead of silently changing it. */
export function withCurrentOption(
  options: readonly string[],
  current: string,
): readonly string[] {
  return options.includes(current) ? options : [current, ...options];
}

function playbackLoop(
  project: ProjectView,
  loopOn: boolean,
): { start: number; end: number | null } | null {
  if (!loopOn) return null;
  const loop = loopSamples(project);
  if (!loop) return { start: 0, end: null };
  return {
    start: loop.startSample / EXPORT_SAMPLE_RATE,
    end: loop.endSample / EXPORT_SAMPLE_RATE,
  };
}

export type EditorShortcut = "select-all" | "clear-selection" | "delete-notes" | null;

type ShortcutTarget = { tagName?: string; isContentEditable?: boolean } | null;

/** Editor shortcuts apply only outside form controls and editable text. */
export function editorShortcut(
  event: { key: string; ctrlKey: boolean; metaKey: boolean; isComposing?: boolean },
  target: ShortcutTarget,
): EditorShortcut {
  if (event.isComposing) return null;
  if (
    target &&
    (target.tagName === "INPUT" ||
      target.tagName === "TEXTAREA" ||
      target.tagName === "SELECT" ||
      target.isContentEditable)
  ) {
    return null;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a") return "select-all";
  if (event.key === "Escape") return "clear-selection";
  if (event.key === "Delete" || event.key === "Backspace") return "delete-notes";
  return null;
}

function validSelections(
  project: ProjectView,
  selectedTrackId: string | null,
  selections: NoteSelection[],
): NoteSelection[] {
  return selections.filter((selection) => {
    if (selection.trackId !== selectedTrackId) return false;
    const track = project.tracks.find((item) => item.id === selection.trackId);
    return (
      track !== undefined &&
      Number.isInteger(selection.index) &&
      selection.index >= 0 &&
      selection.index < track.notes.length
    );
  });
}

export function Editor({
  project,
  resetKey,
  editable,
  active,
  onEdit,
  onOpenAiModify,
  onModifyNoteWithAi,
  onSelectionChange,
  ref,
}: Props) {
  const { t } = useI18n();
  const [settings, setSettings] = useState<Record<string, TrackSetting>>(() =>
    defaultTrackSettings(project),
  );
  const [instrumentOptions, setInstrumentOptions] = useState<InstrumentOption[]>([]);
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(
    project.tracks[0]?.id ?? null,
  );
  const [selectedNotes, setSelectedNotes] = useState<NoteSelection[]>([]);
  const [snap, setSnap] = useState(16);
  const [loopOn, setLoopOn] = useState(project.loop !== undefined);
  const [playing, setPlaying] = useState(false);
  const [loading, setLoading] = useState(false);
  const [removeBarConfirming, setRemoveBarConfirming] = useState(false);
  const [removeBarError, setRemoveBarError] = useState(false);
  const removeBarConfirmingRef = useRef(false);
  const [playhead, setPlayhead] = useState(0);
  const [audioError, setAudioError] = useState(false);
  const [playError, setPlayError] = useState<{ message: string; issues: ValidationIssue[] } | null>(
    null,
  );
  const [playWarnings, setPlayWarnings] = useState<ValidationIssue[]>([]);
  const playerRef = useRef<AudioPlayer | null>(null);
  const playTokenRef = useRef(0);
  const loadingRef = useRef(false);
  loadingRef.current = loading;
  const playingRef = useRef(false);
  playingRef.current = playing;
  const playheadRef = useRef(0);
  playheadRef.current = playhead;
  const projectRef = useRef(project);
  projectRef.current = project;
  const loopOnRef = useRef(loopOn);
  loopOnRef.current = loopOn;
  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const projectRenderKey = renderCacheKey(project);
  const projectRenderKeyRef = useRef(projectRenderKey);

  function getPlayer(): AudioPlayer {
    if (!playerRef.current) playerRef.current = new AudioPlayer();
    return playerRef.current;
  }

  useImperativeHandle(ref, () => ({ stop, trackSettings: () => settings }), [settings]);

  // Unmount: drop oscillators, timer, RAF and the AudioContext.
  useEffect(
    () => () => {
      playTokenRef.current += 1;
      cancelPendingProjectRender();
      playerRef.current?.dispose();
    },
    [],
  );

  // Load demo / Open JSON: reset playback, mixer, selection. Edits keep resetKey stable.
  useEffect(() => {
    stop();
    setSettings(defaultTrackSettings(project));
    setSelectedTrackId(project.tracks[0]?.id ?? null);
    setSelectedNotes([]);
    setLoopOn(project.loop !== undefined);
    setAudioError(false);
    setPlayError(null);
    setPlayWarnings([]);
    setRemoveBarError(false);
    invalidateProjectRender();
    // Only a fresh load resets; project edits must not touch session state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  // Project view changes (edits, undo/redo, fallback, reload) stop playback and invalidate PCM.
  useEffect(() => {
    if (projectRenderKeyRef.current === projectRenderKey) return;
    projectRenderKeyRef.current = projectRenderKey;
    invalidateProjectRender();
    stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectRenderKey]);

  const activeSelections = useMemo(
    () => validSelections(project, selectedTrackId, selectedNotes),
    [project, selectedTrackId, selectedNotes],
  );
  const selectionContext = useMemo(
    () => buildSelectedNotesContext(project, selectedTrackId, activeSelections),
    [project, selectedTrackId, activeSelections],
  );

  useEffect(() => {
    onSelectionChange?.(selectionContext);
  }, [selectionContext, onSelectionChange]);

  // After edits/undo the selected track or selected notes can disappear.
  useEffect(() => {
    if (!selectedTrackId || !project.tracks.some((track) => track.id === selectedTrackId)) {
      const fallback = project.tracks[0]?.id ?? null;
      if (fallback !== selectedTrackId) setSelectedTrackId(fallback);
    }
    if (activeSelections.length !== selectedNotes.length) {
      setSelectedNotes(activeSelections);
    }
  }, [project.tracks, selectedTrackId, selectedNotes, activeSelections]);

  const loopWindowTicks = loopWindow(project, loopOn);
  const loopKey = `${loopOn}:${loopWindowTicks.startTick}:${loopWindowTicks.endTick}`;
  const loopKeyRef = useRef(loopKey);

  // Loop changes while playing/loading stop playback; the next Play uses the new window.
  useEffect(() => {
    if (loopKeyRef.current === loopKey) return;
    loopKeyRef.current = loopKey;
    if (playing || loading) stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loopKey, playing, loading]);

  // Volume/mute/solo changes reach a running player immediately.
  useEffect(() => {
    const player = playerRef.current;
    if (!player?.playing) return;
    player.update(
      buildSchedule(project, { loop: loopOn, trackSettings: settings }),
      trackMix(project, settings),
    );
  }, [project, loopOn, settings]);

  // Instrument options come from the desktop sound source list; re-read when the Edit tab
  // becomes active so imports show up without restarting. Browser/failure stays empty.
  useEffect(() => {
    if (!active) return;
    if (!isTauri()) {
      setInstrumentOptions([]);
      return;
    }
    let stale = false;
    listSoundSources()
      .then((list) => {
        if (!stale) setInstrumentOptions(flattenInstrumentOptions(list.sources));
      })
      .catch(() => {
        if (!stale) setInstrumentOptions([]);
      });
    return () => {
      stale = true;
    };
  }, [active]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const player = playerRef.current;
      if (!player?.playing) {
        if (playingRef.current) {
          setPlayingState(false);
          setPlayheadState(0);
        }
        return;
      }
      setPlayheadState(player.position());
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  // Editing while audio runs would keep scheduling stale notes; stop and rewind instead.
  function applyPatch(patch: ProjectPatch): boolean {
    if (playing || loading) stop();
    return onEdit(patch);
  }

  function selectTrack(trackId: string) {
    setSelectedTrackId(trackId);
    setSelectedNotes([]);
  }

  function handleAddTrack(input: NewTrackInput): boolean {
    if (!editable) return false;
    const result = addTrackPatch(project, input);
    if (!result) return false;
    if (!applyPatch(result.patch)) return false;
    setSelectedTrackId(result.trackId);
    setSelectedNotes([]);
    return true;
  }

  function handleChangeInstrument(trackId: string, instrument: InstrumentRef): boolean {
    if (!editable) return false;
    const patch = setInstrumentPatch(project, trackId, {
      sourceId: instrument.source_id,
      preset: instrument.preset,
    });
    if (!patch) return false;
    return applyPatch(patch);
  }

  function handleKeyChange(next: { tonic: string; mode: string }) {
    if (!editable) return;
    const patch = setKeyPatch(project, next);
    if (patch) applyPatch(patch);
  }

  async function removeLastBar() {
    if (removeBarConfirmingRef.current) return;
    removeBarConfirmingRef.current = true;
    setRemoveBarConfirming(true);
    setRemoveBarError(false);
    let confirmed = false;
    try {
      const title = t("removeLastBarConfirmTitle");
      const body = t("removeLastBarConfirmBody");
      confirmed = isTauri()
        ? await ask(body, {
            title,
            kind: "warning",
            okLabel: t("removeLastBar"),
            cancelLabel: t("cancel"),
          })
        : window.confirm(`${title}\n\n${body}`);
    } catch {
      setRemoveBarError(true);
      return;
    } finally {
      removeBarConfirmingRef.current = false;
      setRemoveBarConfirming(false);
    }
    if (!confirmed) return;
    const patch = removeBarPatch(projectRef.current);
    if (!patch) return;
    if (applyPatch(patch)) setSelectedNotes([]);
  }

  function deleteSelectedNotes() {
    if (activeSelections.length === 0) return;
    const trackId = activeSelections[0].trackId;
    if (activeSelections.some((item) => item.trackId !== trackId)) return;
    const patch = deleteNotesPatch(
      project,
      trackId,
      activeSelections.map((item) => item.index),
    );
    if (!patch) return;
    if (applyPatch(patch)) setSelectedNotes([]);
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!active || event.isComposing) return;
      const target = event.target as HTMLElement | null;
      const shortcut = editorShortcut(event, target);
      if (!shortcut || !editable) return;
      if (shortcut === "select-all") {
        event.preventDefault();
        const track = selectedTrackId
          ? project.tracks.find((item) => item.id === selectedTrackId)
          : undefined;
        setSelectedNotes(
          track ? track.notes.map((_, index) => ({ trackId: track.id, index })) : [],
        );
        return;
      }
      if (shortcut === "clear-selection") {
        if (activeSelections.length === 0) return;
        event.preventDefault();
        setSelectedNotes([]);
        return;
      }
      if (activeSelections.length === 0) return;
      event.preventDefault();
      deleteSelectedNotes();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, activeSelections, editable, project, playing, onEdit, selectedTrackId]);

  function setPlayingState(next: boolean) {
    playingRef.current = next;
    setPlaying(next);
  }

  function setPlayheadState(next: number) {
    playheadRef.current = next;
    setPlayhead(next);
  }

  function clampPlayhead(seconds: number): number {
    const currentProject = projectRef.current;
    const maxSeconds = ticksToSeconds(
      loopWindow(currentProject, loopOnRef.current).endTick,
      currentProject.ppq,
      currentProject.tempo,
    );
    if (!Number.isFinite(seconds)) return 0;
    return Math.min(maxSeconds, Math.max(0, seconds));
  }

  function startPlayback(
    player: AudioPlayer,
    external: Map<string, Int16Array | null> | undefined,
    token: number,
    startSeconds: number,
  ) {
    if (token !== playTokenRef.current) return;
    const currentProject = projectRef.current;
    const currentSettings = settingsRef.current;
    const schedule = buildSchedule(currentProject, {
      loop: loopOnRef.current,
      trackSettings: currentSettings,
    });
    const mix = trackMix(currentProject, currentSettings);
    const started = player.start(
      schedule,
      mix,
      external,
      playbackLoop(currentProject, loopOnRef.current),
      startSeconds,
    );
    if (!started) {
      setLoading(false);
      setPlayingState(false);
      setPlayheadState(0);
      setAudioError(true);
      return;
    }
    setAudioError(false);
    setLoading(false);
    setPlayingState(true);
  }

  function applyRenderResult(
    player: AudioPlayer,
    result: ProjectRenderResult,
    token: number,
    startSeconds: number,
  ) {
    if (token !== playTokenRef.current) return;
    if (!result.ok) {
      setLoading(false);
      setPlayingState(false);
      setPlayheadState(0);
      player.stop();
      setPlayError({
        message:
          result.issues.map((issue) => `${issue.code}: ${issue.message}`).join("; ") ||
          "Sound source rendering failed.",
        issues: result.issues,
      });
      return;
    }
    setPlayWarnings(exportTrackWarnings(projectRef.current, result));
    startPlayback(player, externalPcmMap(projectRef.current, result), token, startSeconds);
  }

  function startFrom(targetSeconds: number) {
    const player = getPlayer();
    const token = ++playTokenRef.current;
    player.onError = () => {
      playTokenRef.current += 1;
      cancelPendingProjectRender();
      player.stop();
      setLoading(false);
      setPlayingState(false);
      setPlayheadState(0);
      setAudioError(true);
    };
    setAudioError(false);
    setPlayError(null);
    setPlayWarnings([]);
    setPlayheadState(targetSeconds);
    player.stop();
    if (!player.prepare()) {
      setLoading(false);
      setPlayingState(false);
      setPlayheadState(0);
      setAudioError(true);
      return;
    }

    const currentProject = projectRef.current;
    if (!isDesktopRuntime() || !hasExternalTracks(currentProject)) {
      startPlayback(player, undefined, token, targetSeconds);
      return;
    }
    const cached = getCachedProjectRender(currentProject);
    if (cached) {
      applyRenderResult(player, cached, token, targetSeconds);
      return;
    }
    setLoading(true);
    setPlayingState(false);
    void loadProjectRender(currentProject).then(
      (result) => {
        if (token !== playTokenRef.current) return;
        if (result === null) {
          setLoading(false);
          setPlayingState(false);
          setPlayheadState(0);
          player.stop();
          return;
        }
        setLoading(false);
        applyRenderResult(player, result, token, targetSeconds);
      },
      (error: unknown) => {
        if (token !== playTokenRef.current) return;
        setLoading(false);
        setPlayingState(false);
        setPlayheadState(0);
        player.stop();
        setPlayError({
          message: error instanceof Error ? error.message : String(error),
          issues: [],
        });
      },
    );
  }

  function play() {
    if (loadingRef.current || playingRef.current) return;
    startFrom(clampPlayhead(playheadRef.current));
  }

  function pause() {
    const player = playerRef.current;
    const position = player?.playing ? player.position() : playheadRef.current;
    playTokenRef.current += 1;
    cancelPendingProjectRender();
    player?.stop();
    setLoading(false);
    setPlayingState(false);
    setPlayheadState(clampPlayhead(position));
  }

  function seekToSeconds(seconds: number) {
    if (loadingRef.current) return;
    const target = clampPlayhead(seconds);
    setPlayheadState(target);
    if (!playingRef.current) return;
    startFrom(target);
  }

  function stop() {
    playTokenRef.current += 1;
    cancelPendingProjectRender();
    playerRef.current?.stop();
    setLoading(false);
    setPlayingState(false);
    setPlayheadState(0);
  }

  function updateTrack(trackId: string, patch: Partial<TrackSetting>) {
    setSettings((previous) => {
      const track = project.tracks.find((item) => item.id === trackId);
      if (!track) return previous;
      const current = previous[trackId] ?? defaultTrackSetting(track);
      return { ...previous, [trackId]: { ...current, ...patch } };
    });
  }

  const snapTickSize = snapTicks(project.ppq, snap);
  const beat = barBeat(
    Math.max(0, secondsToTicks(playhead, project.ppq, project.tempo)),
    barTicks(project),
    project.ppq,
  );
  const totalSeconds = ticksToSeconds(project.length_ticks, project.ppq, project.tempo);
  const barPatch = addBarPatch(project);
  const removePatch = removeBarPatch(project);
  const tonicOptions = withCurrentOption(KEY_TONICS, project.key.tonic);
  const modeOptions = withCurrentOption(KEY_MODES, project.key.mode);
  const selectedTrack = selectedTrackId
    ? (project.tracks.find((track) => track.id === selectedTrackId) ?? null)
    : null;

  return (
    <section className="editor">
      <section className="panel transport-card">
      <h2>{t("playbackHeading")}</h2>
      <div className="transport">
        <div className="transport-group">
          <button
            className="transport-primary"
            onClick={playing ? pause : play}
            disabled={loading}
          >
            {playing ? t("pause") : t("play")}
          </button>
          <button onClick={stop} disabled={!playing && !loading && playhead === 0}>
            {t("stop")}
          </button>
        </div>
        <div className="transport-group">
          <button type="button" onClick={onOpenAiModify}>
            {t("aiModifyHeading")}
          </button>
        </div>
        <div className="transport-group">
          <label className="toggle">
            <input
              type="checkbox"
              checked={loopOn}
              onChange={(event) => setLoopOn(event.target.checked)}
            />
            Loop
          </label>
          <label className="toggle">
            Snap
            <select
              aria-label="Snap"
              value={snap}
              onChange={(event) => setSnap(Number(event.target.value))}
            >
              {SNAP_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option === 12 ? t("snapTripletOption") : `1/${option}`}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="transport-group" title={t("keyTitle")}>
          <span>{t("keyLabel")}</span>
          <select
            aria-label={t("keyTonicLabel")}
            title={t("keyTitle")}
            value={project.key.tonic}
            disabled={!editable}
            onChange={(event) =>
              handleKeyChange({ tonic: event.target.value, mode: project.key.mode })
            }
          >
            {tonicOptions.map((tonic) => (
              <option key={tonic} value={tonic}>
                {tonic}
              </option>
            ))}
          </select>
          <select
            aria-label={t("keyModeLabel")}
            title={t("keyTitle")}
            value={project.key.mode}
            disabled={!editable}
            onChange={(event) =>
              handleKeyChange({ tonic: project.key.tonic, mode: event.target.value })
            }
          >
            {modeOptions.map((mode) => (
              <option key={mode} value={mode}>
                {mode}
              </option>
            ))}
          </select>
        </div>
        <div className="transport-group transport-meta">
          <span>{project.tempo} BPM</span>
          <span>
            Bar {beat.bar} · Beat {beat.beat}
          </span>
          <span>
            {playhead.toFixed(2)}s / {totalSeconds.toFixed(2)}s
          </span>
          {loading && <span className="muted">{t("playbackLoading")}</span>}
          {audioError && <span className="error">{t("audioUnavailable")}</span>}
          {playError && (
            <span className="error">{t("playbackFailed", { error: playError.message })}</span>
          )}
        </div>
      </div>
      {playError && playError.issues.length > 0 && <IssueList issues={playError.issues} />}
      {playWarnings.length > 0 && (
        <>
          <p className="muted">{t("playbackWarnings", { count: playWarnings.length })}</p>
          <IssueList issues={playWarnings} />
        </>
      )}
      </section>
      <div className="editor-grid">
        <TrackPanel
          project={project}
          settings={settings}
          selectedTrackId={selectedTrackId}
          editable={editable}
          resetKey={resetKey}
          instrumentOptions={instrumentOptions}
          onSelect={selectTrack}
          onChange={updateTrack}
          onAddTrack={handleAddTrack}
          onChangeInstrument={handleChangeInstrument}
        />
        <section className="roll">
          <div className="roll-head">
            <h2>Piano roll</h2>
            <div className="roll-head-actions">
              <button
                type="button"
                onClick={() => {
                  if (barPatch) applyPatch(barPatch);
                }}
                disabled={!editable || barPatch === null}
                title={t("addBarTitle")}
              >
                {t("addBar")}
              </button>
              <button
                type="button"
                className="danger-button"
                onClick={() => void removeLastBar()}
                disabled={!editable || removePatch === null || removeBarConfirming}
                title={t("removeLastBarTitle")}
              >
                {t("removeLastBar")}
              </button>
            </div>
          </div>
          <div className="roll-head-live" aria-live="polite">
            {activeSelections.length > 0 && (
              <span className="roll-selection-count">
                {activeSelections.length === 1
                  ? t("noteSelected")
                  : t("notesSelected", { count: activeSelections.length })}
              </span>
            )}
          </div>
          {removeBarError && (
            <p className="error roll-hint" role="alert">
              {t("removeLastBarConfirmError")}
            </p>
          )}
          {editable && <p className="muted roll-help">{t("rollHelp")}</p>}
          {editable && selectedTrack && selectedTrack.notes.length === 0 && (
            <p className="muted roll-hint">{t("emptyTrackHint")}</p>
          )}
          {!editable && <p className="error">{t("invalidNotes")}</p>}
          <PianoRoll
            project={project}
            selectedTrackId={selectedTrackId}
            selectedNotes={activeSelections}
            snap={snapTickSize}
            editable={editable}
            onSelectTrack={selectTrack}
            onSelectNotes={setSelectedNotes}
            onEdit={applyPatch}
            playheadSeconds={playhead}
            onSeekSeconds={seekToSeconds}
          />
        </section>
        {editable && (
          <Inspector
            project={project}
            selections={activeSelections}
            snap={snapTickSize}
            onChange={applyPatch}
            onDelete={deleteSelectedNotes}
            onModifyWithAi={(track, note) => {
              const ticks = barTicks(project) ?? project.ppq * 4;
              const bar = Math.floor(note.start_tick / ticks) + 1;
              onModifyNoteWithAi(
                `Track "${track.name}" (${track.id}), bar ${bar}, note pitch ${note.pitch}: `,
              );
            }}
          />
        )}
      </div>
    </section>
  );
}
