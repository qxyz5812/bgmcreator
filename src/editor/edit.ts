import {
  barTicks,
  KEY_MODES,
  KEY_TONICS,
  TRACK_ROLES,
  type AddBarPatch,
  type AddTrackPatch,
  type Note,
  type NotePatch,
  type ProjectPatch,
  type ProjectView,
  type RemoveBarPatch,
  type SetInstrumentPatch,
  type SetKeyPatch,
} from "../project";

export { TRACK_ROLES };

export type SnapMode = "floor" | "nearest";
export type NoteSelection = { trackId: string; index: number };
export type NoteUpdate = { index: number; note: Note };
export type PitchBounds = { min: number; max: number };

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

/** Atomic delete patch for several notes on one track; null for empty or invalid indices. */
export function deleteNotesPatch(
  project: ProjectView,
  trackId: string,
  indices: readonly number[],
): ProjectPatch | null {
  const track = project.tracks.find((item) => item.id === trackId);
  if (!track || !Array.isArray(indices) || indices.length === 0) return null;
  const unique = new Set<number>();
  for (const index of indices) {
    if (!Number.isInteger(index) || index < 0 || index >= track.notes.length) return null;
    unique.add(index);
  }
  if (unique.size === 0) return null;
  return {
    kind: "batch_notes",
    trackId,
    deletes: Array.from(unique).sort((a, b) => a - b),
  };
}

/**
 * Move selected notes by one shared, anchor-snapped offset, clamping the whole
 * group inside `length_ticks` and the frozen pitch bounds without changing spacing.
 */
export function moveNotes(
  project: ProjectView,
  trackId: string,
  indices: readonly number[],
  anchorIndex: number,
  deltaTick: number,
  deltaRows: number,
  snap: number,
  pitchBounds: PitchBounds,
): NoteUpdate[] | null {
  const track = project.tracks.find((item) => item.id === trackId);
  if (!track || !Array.isArray(indices) || indices.length === 0) return null;
  if (
    !Number.isFinite(deltaTick) ||
    !Number.isFinite(deltaRows) ||
    !Number.isFinite(pitchBounds.min) ||
    !Number.isFinite(pitchBounds.max)
  ) {
    return null;
  }
  const unique = new Set<number>();
  for (const index of indices) {
    if (!Number.isInteger(index) || index < 0 || index >= track.notes.length) return null;
    if (unique.has(index)) return null;
    unique.add(index);
  }
  if (!Number.isInteger(anchorIndex) || !unique.has(anchorIndex)) return null;

  const anchor = track.notes[anchorIndex];
  const snappedStart = snapTick(anchor.start_tick + deltaTick, snap, "nearest");
  let tickOffset = snappedStart - anchor.start_tick;

  let minStart = Infinity;
  let maxEnd = -Infinity;
  let minPitch = Infinity;
  let maxPitch = -Infinity;
  for (const index of indices) {
    const note = track.notes[index];
    minStart = Math.min(minStart, note.start_tick);
    maxEnd = Math.max(maxEnd, note.start_tick + note.duration_ticks);
    minPitch = Math.min(minPitch, note.pitch);
    maxPitch = Math.max(maxPitch, note.pitch);
  }
  const minTickOffset = -minStart;
  const maxTickOffset = project.length_ticks - maxEnd;
  if (minTickOffset > maxTickOffset) return null;
  tickOffset = clamp(tickOffset, minTickOffset, maxTickOffset);

  const lowerPitch = Math.max(0, Math.min(127, Math.min(pitchBounds.min, pitchBounds.max)));
  const upperPitch = Math.min(127, Math.max(0, Math.max(pitchBounds.min, pitchBounds.max)));
  const minPitchOffset = lowerPitch - minPitch;
  const maxPitchOffset = upperPitch - maxPitch;
  if (minPitchOffset > maxPitchOffset) return null;
  const pitchOffset = clamp(-Math.round(deltaRows), minPitchOffset, maxPitchOffset);

  return indices.map((index) => {
    const note = track.notes[index];
    return {
      index,
      note: {
        ...note,
        start_tick: note.start_tick + tickOffset,
        pitch: note.pitch + pitchOffset,
      },
    };
  });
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

function randomIdPart(): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : Math.random().toString(36).slice(2);
  return random.replace(/[^A-Za-z0-9_.-]/g, "") || Date.now().toString(36);
}

/** Stable note id for edits; matches the schema's id character class. */
export function newNoteId(): string {
  return `n_${randomIdPart()}`;
}

/** Track id matching the schema pattern and length cap, avoiding ids the caller knows. */
export function newTrackId(usedIds: ReadonlySet<string> = new Set()): string {
  for (let attempt = 0; attempt < 100; attempt++) {
    const id = `t_${randomIdPart()}`.slice(0, 64);
    if (!usedIds.has(id)) return id;
  }
  // Random ids kept colliding (stubbed or tiny space): add a numeric suffix instead.
  let counter = 1;
  let id = "";
  do {
    id = `t_${randomIdPart()}_${counter++}`.slice(0, 64);
  } while (usedIds.has(id));
  return id;
}

const TRACK_NAME_MAX = 120;
const INSTRUMENT_FIELD_MAX = 64;
const TRACK_ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

export type NewTrackInput = { name: string; role: string; sourceId: string; preset: string };
export type AddTrackResult = { patch: AddTrackPatch; trackId: string };

function projectIds(project: ProjectView): Set<string> {
  const ids = new Set<string>([project.id]);
  for (const track of project.tracks) {
    ids.add(track.id);
    for (const note of track.notes) if (note.id) ids.add(note.id);
  }
  const adaptive = project.adaptive;
  if (adaptive) {
    const blocks: Array<Array<{ id: string }> | undefined> = [
      adaptive.stems,
      adaptive.layers,
      adaptive.segments,
      adaptive.parameters,
      adaptive.transitions,
    ];
    for (const block of blocks) {
      if (!block) continue;
      for (const item of block) ids.add(item.id);
    }
  }
  return ids;
}

/** Build an empty track patch from the manual form; null when any field is invalid. */
export function addTrackPatch(
  project: ProjectView,
  input: NewTrackInput,
  trackId?: string,
): AddTrackResult | null {
  const name = input.name.trim();
  const role = input.role.trim();
  const sourceId = input.sourceId.trim();
  const preset = input.preset.trim();
  if (
    !name ||
    name.length > TRACK_NAME_MAX ||
    !(TRACK_ROLES as readonly string[]).includes(role) ||
    !sourceId ||
    sourceId.length > INSTRUMENT_FIELD_MAX ||
    !preset ||
    preset.length > INSTRUMENT_FIELD_MAX
  ) {
    return null;
  }
  const id = trackId ?? newTrackId(projectIds(project));
  if (!TRACK_ID_PATTERN.test(id)) return null;
  const track = {
    id,
    name,
    role,
    instrument_ref: { source_id: sourceId, preset },
    notes: [],
  };
  return { patch: { kind: "add_track", track }, trackId: id };
}

/** Build a no-op-free instrument change patch; null when unchanged or invalid. */
export function setInstrumentPatch(
  project: ProjectView,
  trackId: string,
  input: { sourceId: string; preset: string },
): SetInstrumentPatch | null {
  const track = project.tracks.find((item) => item.id === trackId);
  if (!track) return null;
  const sourceId = input.sourceId.trim();
  const preset = input.preset.trim();
  if (
    !sourceId ||
    sourceId.length > INSTRUMENT_FIELD_MAX ||
    !preset ||
    preset.length > INSTRUMENT_FIELD_MAX
  ) {
    return null;
  }
  if (track.instrument_ref.source_id === sourceId && track.instrument_ref.preset === preset) {
    return null;
  }
  return { kind: "set_instrument", trackId, instrument_ref: { source_id: sourceId, preset } };
}

/** Append one bar; loop extension is decided by the raw JSON's old loop end. */
export function addBarPatch(project: ProjectView): AddBarPatch | null {
  const ticks = barTicks(project);
  if (ticks === null) return null;
  if (!Number.isSafeInteger(project.length_ticks) || project.length_ticks < 1) return null;
  const length = project.length_ticks + ticks;
  if (!Number.isSafeInteger(length) || length <= project.length_ticks) return null;
  return { kind: "add_bar", length_ticks: length };
}

/** Remove the last bar when at least two aligned bars remain. */
export function removeBarPatch(project: ProjectView): RemoveBarPatch | null {
  const ticks = barTicks(project);
  if (ticks === null || !Number.isSafeInteger(ticks)) return null;
  const length = project.length_ticks;
  if (!Number.isSafeInteger(length) || length < 1 || length % ticks !== 0) return null;
  const next = length - ticks;
  if (!Number.isSafeInteger(next) || next < ticks) return null;
  return { kind: "remove_bar", length_ticks: next };
}

/** Build a key change patch from valid schema enums; null when unchanged or invalid. */
export function setKeyPatch(
  project: ProjectView,
  key: { tonic: string; mode: string },
): SetKeyPatch | null {
  if (typeof key?.tonic !== "string" || typeof key?.mode !== "string") return null;
  if (
    !(KEY_TONICS as readonly string[]).includes(key.tonic) ||
    !(KEY_MODES as readonly string[]).includes(key.mode)
  ) {
    return null;
  }
  if (project.key.tonic === key.tonic && project.key.mode === key.mode) return null;
  return { kind: "set_key", key: { tonic: key.tonic, mode: key.mode } };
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
