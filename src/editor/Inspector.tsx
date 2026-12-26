import { useEffect, useState } from "react";

import type { Note, NotePatch, ProjectView, Track } from "../project";
import { useI18n } from "../i18n";
import { barBeatTick, updateNotePatch, type NoteSelection } from "./edit";

type Props = {
  project: ProjectView;
  selections: NoteSelection[];
  snap: number;
  onChange: (patch: NotePatch) => void;
  onDelete: () => void;
  onModifyWithAi: (track: Track, note: Note) => void;
};

type Draft = { pitch: string; duration: string; velocity: string };

/** Edit the selected note's pitch, duration and velocity. */
export function Inspector({ project, selections, snap, onChange, onDelete, onModifyWithAi }: Props) {
  const { t } = useI18n();
  const selection = selections.length === 1 ? selections[0] : null;
  const track = selection ? project.tracks.find((item) => item.id === selection.trackId) : null;
  const note = selection && track ? track.notes[selection.index] : undefined;
  const [draft, setDraft] = useState<Draft>({ pitch: "", duration: "", velocity: "" });

  // Mirror the note's clamped values; an empty draft is kept so typing works.
  useEffect(() => {
    if (!note) return;
    setDraft({
      pitch: String(note.pitch),
      duration: String(note.duration_ticks),
      velocity: String(note.velocity),
    });
  }, [selection?.trackId, selection?.index, note?.pitch, note?.duration_ticks, note?.velocity]);

  if (selections.length > 1) {
    return (
      <section className="inspector">
        <h3>{t("noteHeading")}</h3>
        <div className="inspector-fields">
          <span className="muted">{t("notesSelected", { count: selections.length })}</span>
          <button type="button" onClick={onDelete}>
            {t("deleteNotes")}
          </button>
        </div>
        <p className="muted inspector-hint">{t("multiSelectHint")}</p>
      </section>
    );
  }

  if (!selection || !track || !note) {
    return (
      <section className="inspector">
        <h3>{t("noteHeading")}</h3>
        <div className="inspector-fields" />
        <p className="muted inspector-hint">{t("selectNotePrompt")}</p>
      </section>
    );
  }

  function update(field: keyof Draft, text: string, values: Parameters<typeof updateNotePatch>[3]) {
    setDraft((previous) => ({ ...previous, [field]: text }));
    const value = Number(text);
    if (text.trim() === "" || !Number.isFinite(value)) return;
    const patch = updateNotePatch(project, selection!.trackId, selection!.index, values);
    if (patch) onChange(patch);
  }

  return (
    <section className="inspector">
      <h3>{t("noteHeading")}</h3>
      <div className="inspector-fields">
        <span className="muted">{track.name}</span>
        <label>
          {t("pitchField")}
          <input
            type="number"
            aria-label={t("notePitchLabel")}
            title={t("pitchFieldTitle")}
            min={0}
            max={127}
            value={draft.pitch}
            onChange={(event) => update("pitch", event.target.value, { pitch: Number(event.target.value) })}
          />
        </label>
        <label>
          {t("startField")}
          <span className="muted" aria-label={t("noteStartLabel")}>
            {barBeatTick(note.start_tick, project.ppq, project.time_signature)}
          </span>
        </label>
        <label>
          {t("durationField")}
          <input
            type="number"
            aria-label={t("noteDurationLabel")}
            title={t("durationFieldTitle")}
            min={1}
            step={snap}
            value={draft.duration}
            onChange={(event) =>
              update("duration", event.target.value, { duration_ticks: Number(event.target.value) })
            }
          />
        </label>
        <label>
          {t("velocityField")}
          <input
            type="number"
            aria-label={t("noteVelocityLabel")}
            title={t("velocityFieldTitle")}
            min={1}
            max={127}
            value={draft.velocity}
            onChange={(event) =>
              update("velocity", event.target.value, { velocity: Number(event.target.value) })
            }
          />
        </label>
        <button type="button" onClick={onDelete}>
          {t("deleteNote")}
        </button>
        <button type="button" onClick={() => onModifyWithAi(track, note)}>
          {t("modifyWithAi")}
        </button>
      </div>
      <p className="muted inspector-hint" />
    </section>
  );
}
