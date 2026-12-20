import { barTicks, type ProjectView } from "../project";
import type { NoteSelection } from "../editor/edit";

/**
 * One selected note of the active track (AI Assistance contract §2.7.1).
 * `index` is the 0-based position in track.notes; bars are 1-based.
 */
export type SelectedNoteContext = {
  index: number;
  pitch: number;
  start_tick: number;
  duration_ticks: number;
  velocity: number;
  bar: number;
  end_bar: number;
};

/** Active-track selection context passed to the AI Modify prompt (§2.7.1). */
export type SelectedNotesContext = {
  track_id: string;
  track_name: string;
  role: string;
  notes: SelectedNoteContext[];
  from_bar: number;
  to_bar: number;
};

/**
 * Derive the selected-notes context from the editor selection. Returns null when
 * nothing valid is selected, the track is missing, bar timing is unusable, or the
 * project view cannot be read. Inputs are never mutated.
 */
export function buildSelectedNotesContext(
  project: ProjectView,
  trackId: string | null,
  selections: NoteSelection[],
): SelectedNotesContext | null {
  if (!project || !Array.isArray(project.tracks) || trackId === null) return null;
  const ticks = barTicks(project);
  if (ticks === null) return null;
  const track = project.tracks.find((item) => item.id === trackId);
  if (!track || !Array.isArray(track.notes) || selections.length === 0) return null;

  const indices = new Set<number>();
  for (const selection of selections) {
    if (selection.trackId !== track.id) continue;
    const index = selection.index;
    if (!Number.isInteger(index) || index < 0 || index >= track.notes.length) continue;
    indices.add(index);
  }
  if (indices.size === 0) return null;

  const ordered = [...indices].sort((a, b) => a - b);
  const notes: SelectedNoteContext[] = [];
  for (const index of ordered) {
    const note = track.notes[index];
    if (
      !note ||
      !Number.isFinite(note.pitch) ||
      !Number.isFinite(note.start_tick) ||
      !Number.isFinite(note.duration_ticks) ||
      !Number.isFinite(note.velocity) ||
      note.start_tick < 0 ||
      note.duration_ticks < 1
    ) {
      return null;
    }
    const bar = Math.floor(note.start_tick / ticks) + 1;
    const endTick = note.start_tick + note.duration_ticks - 1;
    const endBar = Math.floor(endTick / ticks) + 1;
    notes.push({
      index,
      pitch: note.pitch,
      start_tick: note.start_tick,
      duration_ticks: note.duration_ticks,
      velocity: note.velocity,
      bar,
      end_bar: endBar,
    });
  }

  const fromBar = Math.min(...notes.map((note) => note.bar));
  const toBar = Math.max(...notes.map((note) => note.end_bar)) + 1;
  return {
    track_id: track.id,
    track_name: track.name,
    role: track.role,
    notes,
    from_bar: fromBar,
    to_bar: toBar,
  };
}
