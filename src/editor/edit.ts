import type { Note, NotePatch, ProjectView } from "../project";

export type SnapMode = "floor" | "nearest";

/** Round a tick position onto the snap grid; invalid snaps fall back to whole ticks. */
export function snapTick(tick: number, snap: number, mode: SnapMode = "nearest"): number {
  const step = Number.isFinite(snap) ? Math.round(snap) : 1;
  if (step < 1) return Math.round(tick);
  return (mode === "floor" ? Math.floor(tick / step) : Math.round(tick / step)) * step;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(min, value), max);
}

function clampInt(value: number, fallback: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return fallback;
  return clamp(Math.round(value), min, max);
}

function withNotes(project: ProjectView, trackId: string, notes: Note[]): ProjectView {
  return {
    ...project,
    tracks: project.tracks.map((track) => (track.id === trackId ? { ...track, notes } : track)),
  };
}

/**
 * Append a note to a track. The start is snapped and the duration shrinks to fit
 * `length_ticks`; returns null when the snapped start is outside the project.
 */
export function addNote(
  project: ProjectView,
  trackId: string,
  pitch: number,
  startTick: number,
  duration: number,
  velocity: number,
  snap: number,
  id?: string,
): ProjectView | null {
  const track = project.tracks.find((item) => item.id === trackId);
  if (!track) return null;
  const start = Math.max(0, snapTick(startTick, snap, "nearest"));
  if (start >= project.length_ticks) return null;
  const maxDuration = project.length_ticks - start;
  const note: Note = {
    id,
    pitch: clampInt(pitch, 60, 0, 127),
    start_tick: start,
    duration_ticks: clampInt(duration, 1, 1, maxDuration),
    velocity: clampInt(velocity, 100, 1, 127),
  };
  return withNotes(project, trackId, [...track.notes, note]);
}

/** Move a note by a tick/pitch delta, snapping the start and clamping to the project. */
export function moveNote(
  project: ProjectView,
  trackId: string,
  noteIndex: number,
  deltaTick: number,
  deltaPitch: number,
  snap: number,
): ProjectView {
  const track = project.tracks.find((item) => item.id === trackId);
  const note = track?.notes[noteIndex];
  if (!track || !note) return project;
  const maxStart = Math.max(0, project.length_ticks - note.duration_ticks);
  const start = clamp(snapTick(note.start_tick + deltaTick, snap, "nearest"), 0, maxStart);
  const pitch = clamp(note.pitch + (Number.isFinite(deltaPitch) ? Math.round(deltaPitch) : 0), 0, 127);
  if (start === note.start_tick && pitch === note.pitch) return project;
  const notes = track.notes.map((item, index) =>
    index === noteIndex ? { ...item, start_tick: start, pitch } : item,
  );
  return withNotes(project, trackId, notes);
}

/** Resize a note by its end tick: at least one snap long, never past `length_ticks`. */
export function resizeNote(
  project: ProjectView,
  trackId: string,
  noteIndex: number,
  newEndTick: number,
  snap: number,
): ProjectView {
  const track = project.tracks.find((item) => item.id === trackId);
  const note = track?.notes[noteIndex];
  if (!track || !note) return project;
  const step = Number.isFinite(snap) && snap >= 1 ? Math.round(snap) : 1;
  const minDuration = Math.min(step, project.length_ticks - note.start_tick);
  const end = clamp(
    snapTick(newEndTick, snap, "nearest"),
    note.start_tick + minDuration,
    project.length_ticks,
  );
  const duration = Math.max(1, end - note.start_tick);
  if (duration === note.duration_ticks) return project;
  const notes = track.notes.map((item, index) =>
    index === noteIndex ? { ...item, duration_ticks: duration } : item,
  );
  return withNotes(project, trackId, notes);
}

/** Remove a note from a track. */
export function deleteNote(
  project: ProjectView,
  trackId: string,
  noteIndex: number,
): ProjectView {
  const track = project.tracks.find((item) => item.id === trackId);
  if (!track || !track.notes[noteIndex]) return project;
  return withNotes(
    project,
    trackId,
    track.notes.filter((_, index) => index !== noteIndex),
  );
}

/** Patch pitch/duration/velocity, clamping each to the schema ranges. */
export function updateNote(
  project: ProjectView,
  trackId: string,
  noteIndex: number,
  patch: Partial<Pick<Note, "pitch" | "duration_ticks" | "velocity">>,
): ProjectView {
  const track = project.tracks.find((item) => item.id === trackId);
  const note = track?.notes[noteIndex];
  if (!track || !note) return project;
  const maxDuration = Math.max(1, project.length_ticks - note.start_tick);
  const next: Note = {
    ...note,
    pitch: patch.pitch !== undefined ? clampInt(patch.pitch, note.pitch, 0, 127) : note.pitch,
    duration_ticks:
      patch.duration_ticks !== undefined
        ? clampInt(patch.duration_ticks, note.duration_ticks, 1, maxDuration)
        : note.duration_ticks,
    velocity:
      patch.velocity !== undefined
        ? clampInt(patch.velocity, note.velocity, 1, 127)
        : note.velocity,
  };
  if (
    next.pitch === note.pitch &&
    next.duration_ticks === note.duration_ticks &&
    next.velocity === note.velocity
  ) {
    return project;
  }
  const notes = track.notes.map((item, index) => (index === noteIndex ? next : item));
  return withNotes(project, trackId, notes);
}

export function setNoteVelocity(
  project: ProjectView,
  trackId: string,
  noteIndex: number,
  velocity: number,
): ProjectView {
  return updateNote(project, trackId, noteIndex, { velocity });
}

function noteAt(project: ProjectView, trackId: string, noteIndex: number): Note | undefined {
  return project.tracks.find((item) => item.id === trackId)?.notes[noteIndex];
}

/** Patch builders reuse the clamped view functions, so UI writes match the tests. */
export function addNotePatch(
  project: ProjectView,
  trackId: string,
  pitch: number,
  startTick: number,
  duration: number,
  velocity: number,
  snap: number,
  id: string,
): NotePatch | null {
  const next = addNote(project, trackId, pitch, startTick, duration, velocity, snap, id);
  if (!next) return null;
  const notes = next.tracks.find((item) => item.id === trackId)?.notes;
  const note = notes?.[notes.length - 1];
  return note ? { kind: "add", trackId, note } : null;
}

export function updateNotePatch(
  project: ProjectView,
  trackId: string,
  noteIndex: number,
  values: Partial<Pick<Note, "pitch" | "duration_ticks" | "velocity">>,
): NotePatch | null {
  const next = updateNote(project, trackId, noteIndex, values);
  const note = next === project ? undefined : noteAt(next, trackId, noteIndex);
  return note ? { kind: "update", trackId, noteIndex, note } : null;
}

/** Pitch a drag shows, clamped to the frozen visible range so rows stay put. */
export function previewPitch(
  basePitch: number,
  deltaRows: number,
  range: { min: number; max: number },
): number {
  return Math.min(range.max, Math.max(range.min, basePitch - Math.round(deltaRows)));
}

/** Stable note id for edits; matches the schema's id character class. */
export function newNoteId(): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2);
  return `n_${random.replace(/[^A-Za-z0-9_.-]/g, "")}`;
}

/** Bar:Beat:Tick label for a tick position (1-based bar/beat, 0-based tick in beat). */
export function barBeatTick(
  tick: number,
  ppq: number,
  timeSignature: { numerator: number; denominator: number },
): string {
  const barLength = (ppq * timeSignature.numerator * 4) / timeSignature.denominator;
  if (!Number.isFinite(barLength) || barLength <= 0) return "1:1:0";
  const safe = Math.max(0, Math.round(tick));
  const bar = Math.floor(safe / barLength) + 1;
  const inBar = safe % barLength;
  const beat = Math.floor(inBar / ppq) + 1;
  const inBeat = Math.round(inBar % ppq);
  return `${bar}:${beat}:${inBeat}`;
}
