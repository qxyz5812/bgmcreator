import { useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from "react";

import { AudioPlayer } from "../audio/player";
import {
  buildSchedule,
  defaultTrackSetting,
  defaultTrackSettings,
  secondsToTicks,
  ticksToSeconds,
  trackMix,
  type TrackSetting,
} from "../audio/schedule";
import {
  barTicks,
  type InstrumentRef,
  type ProjectPatch,
  type ProjectView,
} from "../project";
import { useI18n } from "../i18n";
import { isTauri, listSoundSources } from "../tauri";
import {
  addBarPatch,
  addTrackPatch,
  deleteNotesPatch,
  setInstrumentPatch,
  type NewTrackInput,
  type NoteSelection,
} from "./edit";
import { flattenInstrumentOptions, type InstrumentOption } from "./instruments";
import { AddTrackForm } from "./AddTrackForm";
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
  /** Current project file path; selects the sound sources directory. */
  projectPath?: string | null;
  onEdit: (patch: ProjectPatch) => boolean;
  /** Switch the shell to the AI Modify page. */
  onOpenAiModify: () => void;
  /** Switch to AI Modify with the given instruction prefill. */
  onModifyNoteWithAi: (instruction: string) => void;
  ref?: Ref<EditorHandle>;
};

const SNAP_OPTIONS = [4, 8, 16];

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
  projectPath = null,
  onEdit,
  onOpenAiModify,
  onModifyNoteWithAi,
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
  const [addTrackOpen, setAddTrackOpen] = useState(false);
  const [snap, setSnap] = useState(16);
  const [loopOn, setLoopOn] = useState(project.loop !== undefined);
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const [audioError, setAudioError] = useState(false);
  const playerRef = useRef<AudioPlayer | null>(null);
  const addTrackButtonRef = useRef<HTMLButtonElement>(null);

  function getPlayer(): AudioPlayer {
    if (!playerRef.current) playerRef.current = new AudioPlayer();
    return playerRef.current;
  }

  useImperativeHandle(ref, () => ({ stop, trackSettings: () => settings }), [settings]);

  // Unmount: drop oscillators, timer, RAF and the AudioContext.
  useEffect(() => () => playerRef.current?.dispose(), []);

  // Load demo / Open JSON: reset playback, mixer, selection. Edits keep resetKey stable.
  useEffect(() => {
    playerRef.current?.stop();
    setPlaying(false);
    setPlayhead(0);
    setSettings(defaultTrackSettings(project));
    setSelectedTrackId(project.tracks[0]?.id ?? null);
    setSelectedNotes([]);
    setLoopOn(project.loop !== undefined);
    // Only a fresh load resets; project edits must not touch session state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);

  const activeSelections = useMemo(
    () => validSelections(project, selectedTrackId, selectedNotes),
    [project, selectedTrackId, selectedNotes],
  );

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

  // Mute/solo/volume/loop changes reach a running player immediately.
  useEffect(() => {
    const player = playerRef.current;
    if (!player?.playing) return;
    player.update(
      buildSchedule(project, { loop: loopOn, trackSettings: settings }),
      trackMix(project, settings),
    );
  }, [project, loopOn, settings]);

  // Instrument options come from the desktop sound source list; browser/failure stays empty.
  useEffect(() => {
    if (!isTauri()) {
      setInstrumentOptions([]);
      return;
    }
    let stale = false;
    listSoundSources(projectPath ?? undefined)
      .then((list) => {
        if (!stale) setInstrumentOptions(flattenInstrumentOptions(list.sources));
      })
      .catch(() => {
        if (!stale) setInstrumentOptions([]);
      });
    return () => {
      stale = true;
    };
  }, [projectPath]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    const tick = () => {
      const player = playerRef.current;
      if (!player?.playing) {
        setPlaying(false);
        setPlayhead(0);
        return;
      }
      setPlayhead(player.position());
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  // Editing while audio runs would keep scheduling stale notes; stop and rewind instead.
  function applyPatch(patch: ProjectPatch): boolean {
    if (playing) {
      playerRef.current?.stop();
      setPlaying(false);
      setPlayhead(0);
    }
    return onEdit(patch);
  }

  function selectTrack(trackId: string) {
    setSelectedTrackId(trackId);
    setSelectedNotes([]);
  }

  function closeAddTrackForm() {
    setAddTrackOpen(false);
    addTrackButtonRef.current?.focus();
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

  function play() {
    const player = getPlayer();
    player.onError = () => {
      player.stop();
      setPlaying(false);
      setPlayhead(0);
      setAudioError(true);
    };
    const started = player.start(
      buildSchedule(project, { loop: loopOn, trackSettings: settings }),
      trackMix(project, settings),
    );
    if (!started) {
      setAudioError(true);
      return;
    }
    setAudioError(false);
    setPlaying(true);
  }

  function stop() {
    playerRef.current?.stop();
    setPlaying(false);
    setPlayhead(0);
  }

  function updateTrack(trackId: string, patch: Partial<TrackSetting>) {
    setSettings((previous) => {
      const track = project.tracks.find((item) => item.id === trackId);
      if (!track) return previous;
      const current = previous[trackId] ?? defaultTrackSetting(track);
      return { ...previous, [trackId]: { ...current, ...patch } };
    });
  }

  const snapTicks = Math.max(1, Math.round((project.ppq * 4) / snap));
  const beat = barBeat(
    Math.max(0, secondsToTicks(playhead, project.ppq, project.tempo)),
    barTicks(project),
    project.ppq,
  );
  const totalSeconds = ticksToSeconds(project.length_ticks, project.ppq, project.tempo);
  const barPatch = addBarPatch(project);
  const selectedTrack = selectedTrackId
    ? (project.tracks.find((track) => track.id === selectedTrackId) ?? null)
    : null;

  return (
    <section className="panel editor">
      <h2>{t("playbackHeading")}</h2>
      <div className="transport">
        <div className="transport-group">
          <button className="transport-primary" onClick={play} disabled={playing}>
            {t("play")}
          </button>
          <button onClick={stop} disabled={!playing}>
            {t("stop")}
          </button>
        </div>
        <div className="transport-group">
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
                  1/{option}
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="transport-group transport-meta">
          <span>{project.tempo} BPM</span>
          <span>
            Bar {beat.bar} · Beat {beat.beat}
          </span>
          <span>
            {playhead.toFixed(2)}s / {totalSeconds.toFixed(2)}s
          </span>
          {audioError && <span className="error">{t("audioUnavailable")}</span>}
        </div>
      </div>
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
          onChangeInstrument={handleChangeInstrument}
        />
        <section className="roll">
          <div className="roll-head">
            <h2>Piano roll</h2>
            <div className="roll-head-actions">
              <span className="roll-head-live" aria-live="polite">
                {activeSelections.length > 0 && (
                  <span className="roll-selection-count">
                    {activeSelections.length === 1
                      ? t("noteSelected")
                      : t("notesSelected", { count: activeSelections.length })}
                  </span>
                )}
              </span>
              <button
                ref={addTrackButtonRef}
                type="button"
                onClick={() => setAddTrackOpen((open) => !open)}
                disabled={!editable}
                aria-expanded={addTrackOpen}
                aria-controls="add-track-form"
                title={t("addTrack")}
              >
                {t("addTrack")}
              </button>
            </div>
          </div>
          {addTrackOpen && (
            <AddTrackForm
              editable={editable}
              instrumentOptions={instrumentOptions}
              onAddTrack={handleAddTrack}
              onClose={closeAddTrackForm}
            />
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
            snap={snapTicks}
            editable={editable}
            onSelectTrack={selectTrack}
            onSelectNotes={setSelectedNotes}
            onEdit={applyPatch}
            playheadSeconds={playhead}
          />
          {editable && (
            <Inspector
              project={project}
              selections={activeSelections}
              snap={snapTicks}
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
        </section>
      </div>
    </section>
  );
}
