import { useEffect, useState } from "react";

import type { Note, NotePatch, ProjectView, Track } from "../project";
import { barBeatTick, updateNotePatch } from "./edit";

type Selection = { trackId: string; index: number };

type Props = {
  project: ProjectView;
  selection: Selection | null;
  snap: number;
  onChange: (patch: NotePatch) => void;
  onDelete: () => void;
  onModifyWithAi: (track: Track, note: Note) => void;
};

type Draft = { pitch: string; duration: string; velocity: string };

/** Edit the selected note's pitch, duration and velocity. */
export function Inspector({ project, selection, snap, onChange, onDelete, onModifyWithAi }: Props) {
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

  if (!selection || !track || !note) {
    return (
      <section className="inspector">
        <h3>Note</h3>
        <p className="muted">Select a note to edit it.</p>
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
      <h3>Note</h3>
      <div className="inspector-fields">
        <span className="muted">{track.name}</span>
        <label>
          pitch
          <input
            type="number"
            aria-label="Note pitch"
            min={0}
            max={127}
            value={draft.pitch}
            onChange={(event) => update("pitch", event.target.value, { pitch: Number(event.target.value) })}
          />
        </label>
        <label>
          start
          <span className="muted" aria-label="Note start">
            {barBeatTick(note.start_tick, project.ppq, project.time_signature)}
          </span>
        </label>
        <label>
          duration
          <input
            type="number"
            aria-label="Note duration"
            min={1}
            step={snap}
            value={draft.duration}
            onChange={(event) =>
              update("duration", event.target.value, { duration_ticks: Number(event.target.value) })
            }
          />
        </label>
        <label>
          velocity
          <input
            type="number"
            aria-label="Note velocity"
            min={1}
            max={127}
            value={draft.velocity}
            onChange={(event) =>
              update("velocity", event.target.value, { velocity: Number(event.target.value) })
            }
          />
        </label>
        <button type="button" onClick={onDelete}>
          Delete note
        </button>
        <button type="button" onClick={() => onModifyWithAi(track, note)}>
          Modify with AI…
        </button>
      </div>
    </section>
  );
}
