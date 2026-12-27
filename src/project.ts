export type InstrumentRef = { source_id: string; preset: string };

export type Mixer = {
  gain_db?: number;
  pan?: number;
  mute?: boolean;
  solo?: boolean;
};

export type Note = {
  id?: string;
  pitch: number;
  start_tick: number;
  duration_ticks: number;
  velocity: number;
  articulation?: string;
  slide?: { to_pitch: number; duration_ticks: number };
};

export type Track = {
  id: string;
  name: string;
  role: string;
  instrument_ref: InstrumentRef;
  range?: { min_pitch: number; max_pitch: number };
  mixer?: Mixer;
  stem_id?: string;
  layer_id?: string;
  notes: Note[];
};

export type AdaptiveLayerView = {
  id: string;
  name: string;
};

export type AdaptiveSegmentView = {
  id: string;
  name: string;
  start_tick: number;
  end_tick: number;
  section_id?: string;
};

export type AdaptiveParameterView = {
  id: string;
  name: string;
  min: number;
  max: number;
  default: number;
};

export type AdaptiveTransitionView = {
  id: string;
  from_segment_id: string;
  to_segment_id: string;
  kind: string;
  duration_ticks: number;
};

/** Only the adaptive fields the stem exporter reads; other blocks stay in the raw JSON. */
export type AdaptiveView = {
  stems?: Array<{ id: string; name: string }>;
  layers?: AdaptiveLayerView[];
  segments?: AdaptiveSegmentView[];
  parameters?: AdaptiveParameterView[];
  transitions?: AdaptiveTransitionView[];
  /** Set when a v1.2/v1.3 block or track.layer_id cannot be represented; the exporter fails on it instead of dropping it. */
  invalid?: string;
};

/** Only what MIDI section markers need; other section fields stay in the raw JSON. */
export type SectionView = { name: string; start_tick: number };

export type ProjectView = {
  schema_version: string;
  id: string;
  title: string;
  ppq: number;
  tempo: number;
  time_signature: { numerator: number; denominator: number };
  key: { tonic: string; mode: string };
  length_ticks: number;
  loop?: { start_tick: number; end_tick: number };
  sections?: SectionView[];
  metadata: { version: string; source: { kind: string }; style?: string };
  adaptive?: AdaptiveView;
  tracks: Track[];
};

export type ParsedProject = { project: ProjectView | null; error: string | null };

/** One note-level write against the raw project JSON. */
export type NotePatch =
  | { kind: "add"; trackId: string; note: Note }
  | { kind: "update"; trackId: string; noteIndex: number; note: Note }
  | { kind: "delete"; trackId: string; noteIndex: number };

/** Schema role enum, shared with the manual track form. */
export const TRACK_ROLES = [
  "melody",
  "harmony",
  "bass",
  "rhythm",
  "pad",
  "percussion",
  "other",
] as const;
export type TrackRole = (typeof TRACK_ROLES)[number];

export type AddTrackPatch = {
  kind: "add_track";
  track: { id: string; name: string; role: string; instrument_ref: InstrumentRef; notes: Note[] };
};

export type SetInstrumentPatch = {
  kind: "set_instrument";
  trackId: string;
  instrument_ref: InstrumentRef;
};

export const FALLBACK_SOURCE_ID = "synth_8bit";

export function fallbackPresetForRole(role: string): string {
  if (role === "bass") return "triangle_bass";
  if (role === "percussion") return "noise_perc";
  return "square_lead";
}

/** Replace every track referencing `sourceId` with the built-in 8-bit fallback preset. */
export type FallbackSourcePatch = { kind: "fallback_source"; sourceId: string };

/** Schema key enums, shared with the Edit page key selects. */
export const KEY_TONICS = [
  "C",
  "C#",
  "Db",
  "D",
  "D#",
  "Eb",
  "E",
  "F",
  "F#",
  "Gb",
  "G",
  "G#",
  "Ab",
  "A",
  "A#",
  "Bb",
  "B",
] as const;

export const KEY_MODES = [
  "major",
  "minor",
  "dorian",
  "phrygian",
  "lydian",
  "mixolydian",
  "locrian",
] as const;

export type AddBarPatch = { kind: "add_bar"; length_ticks: number };
export type RemoveBarPatch = { kind: "remove_bar"; length_ticks: number };
export type SetKeyPatch = { kind: "set_key"; key: { tonic: string; mode: string } };

/** One atomic multi-note write against a track: updates merge like `update`; deletes use original indices. */
export type BatchNotesPatch = {
  kind: "batch_notes";
  trackId: string;
  updates?: Array<{ index: number; note: Note }>;
  deletes?: number[];
};

/** Every edit the Edit page can apply to the raw project JSON. */
export type ProjectPatch =
  | NotePatch
  | BatchNotesPatch
  | AddTrackPatch
  | SetInstrumentPatch
  | FallbackSourcePatch
  | AddBarPatch
  | RemoveBarPatch
  | SetKeyPatch;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}

function numberField(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function integerField(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === "number" && Number.isInteger(value) ? value : null;
}

type BlockResult<T> = { value?: T[]; error?: string };

/**
 * Parse one optional v1.2 array block without dropping anything: a malformed block or
 * entry becomes a readable `error` (block, index, field) the exporter turns into a failure.
 */
function parseSegmentBlock(raw: unknown): BlockResult<AdaptiveSegmentView> {
  if (raw === undefined) return {};
  if (!Array.isArray(raw)) return { error: "adaptive.segments must be an array." };
  const segments: AdaptiveSegmentView[] = [];
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) return { error: `adaptive.segments[${index}] must be an object.` };
    const id = stringField(entry, "id");
    if (id === null) return { error: `adaptive.segments[${index}]: "id" must be a string.` };
    const label = `adaptive.segments[${index}] (id "${id}")`;
    const name = stringField(entry, "name");
    if (name === null) return { error: `${label}: "name" must be a string.` };
    const start = integerField(entry, "start_tick");
    if (start === null) return { error: `${label}: "start_tick" must be an integer.` };
    const end = integerField(entry, "end_tick");
    if (end === null) return { error: `${label}: "end_tick" must be an integer.` };
    const sectionId = entry["section_id"];
    if (sectionId !== undefined && typeof sectionId !== "string") {
      return { error: `${label}: "section_id" must be a string.` };
    }
    const segment: AdaptiveSegmentView = { id, name, start_tick: start, end_tick: end };
    if (sectionId !== undefined) segment.section_id = sectionId;
    segments.push(segment);
  }
  return { value: segments };
}

function parseParameterBlock(raw: unknown): BlockResult<AdaptiveParameterView> {
  if (raw === undefined) return {};
  if (!Array.isArray(raw)) return { error: "adaptive.parameters must be an array." };
  const parameters: AdaptiveParameterView[] = [];
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) return { error: `adaptive.parameters[${index}] must be an object.` };
    const id = stringField(entry, "id");
    if (id === null) return { error: `adaptive.parameters[${index}]: "id" must be a string.` };
    const label = `adaptive.parameters[${index}] (id "${id}")`;
    const name = stringField(entry, "name");
    if (name === null) return { error: `${label}: "name" must be a string.` };
    const min = numberField(entry, "min");
    if (min === null) return { error: `${label}: "min" must be a finite number.` };
    const max = numberField(entry, "max");
    if (max === null) return { error: `${label}: "max" must be a finite number.` };
    const defaultValue = numberField(entry, "default");
    if (defaultValue === null) return { error: `${label}: "default" must be a finite number.` };
    parameters.push({ id, name, min, max, default: defaultValue });
  }
  return { value: parameters };
}

function parseTransitionBlock(raw: unknown): BlockResult<AdaptiveTransitionView> {
  if (raw === undefined) return {};
  if (!Array.isArray(raw)) return { error: "adaptive.transitions must be an array." };
  const transitions: AdaptiveTransitionView[] = [];
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) return { error: `adaptive.transitions[${index}] must be an object.` };
    const id = stringField(entry, "id");
    if (id === null) return { error: `adaptive.transitions[${index}]: "id" must be a string.` };
    const label = `adaptive.transitions[${index}] (id "${id}")`;
    const from = stringField(entry, "from_segment_id");
    if (from === null) return { error: `${label}: "from_segment_id" must be a string.` };
    const to = stringField(entry, "to_segment_id");
    if (to === null) return { error: `${label}: "to_segment_id" must be a string.` };
    const kind = stringField(entry, "kind");
    if (kind === null) return { error: `${label}: "kind" must be a string.` };
    const duration = integerField(entry, "duration_ticks");
    if (duration === null) return { error: `${label}: "duration_ticks" must be an integer.` };
    transitions.push({
      id,
      from_segment_id: from,
      to_segment_id: to,
      kind,
      duration_ticks: duration,
    });
  }
  return { value: transitions };
}

function parseLayerBlock(raw: unknown): BlockResult<AdaptiveLayerView> {
  if (raw === undefined) return {};
  if (!Array.isArray(raw)) return { error: "adaptive.layers must be an array." };
  const layers: AdaptiveLayerView[] = [];
  for (const [index, entry] of raw.entries()) {
    if (!isRecord(entry)) return { error: `adaptive.layers[${index}] must be an object.` };
    const id = stringField(entry, "id");
    if (id === null) return { error: `adaptive.layers[${index}]: "id" must be a string.` };
    const label = `adaptive.layers[${index}] (id "${id}")`;
    const name = stringField(entry, "name");
    if (name === null) return { error: `${label}: "name" must be a string.` };
    layers.push({ id, name });
  }
  return { value: layers };
}

function parseTrack(value: unknown, index: number): { track: Track; error?: string } | null {
  if (!isRecord(value)) return null;
  const id = stringField(value, "id");
  const name = stringField(value, "name");
  const role = stringField(value, "role");
  const instrument = value["instrument_ref"];
  if (!id || !name || !role || !isRecord(instrument)) return null;
  const sourceId = stringField(instrument, "source_id");
  const preset = stringField(instrument, "preset");
  const rawNotes = value["notes"];
  if (!sourceId || !preset || !Array.isArray(rawNotes)) return null;

  const notes = rawNotes.map(parseNote).filter((note): note is Note => note !== null);
  const track: Track = { id, name, role, instrument_ref: { source_id: sourceId, preset }, notes };

  const mixer = value["mixer"];
  if (isRecord(mixer)) {
    track.mixer = {
      gain_db: numberField(mixer, "gain_db") ?? undefined,
      pan: numberField(mixer, "pan") ?? undefined,
      mute: typeof mixer["mute"] === "boolean" ? mixer["mute"] : undefined,
      solo: typeof mixer["solo"] === "boolean" ? mixer["solo"] : undefined,
    };
  }
  const range = value["range"];
  if (isRecord(range)) {
    const min = numberField(range, "min_pitch");
    const max = numberField(range, "max_pitch");
    if (min !== null && max !== null) track.range = { min_pitch: min, max_pitch: max };
  }
  const stemId = stringField(value, "stem_id");
  if (stemId !== null) track.stem_id = stemId;
  const layerId = value["layer_id"];
  if (layerId !== undefined) {
    if (typeof layerId !== "string") {
      return { track, error: `tracks[${index}] (id "${id}"): "layer_id" must be a string.` };
    }
    track.layer_id = layerId;
  }
  return { track };
}

function parseNote(value: unknown): Note | null {
  if (!isRecord(value)) return null;
  const pitch = numberField(value, "pitch");
  const start = numberField(value, "start_tick");
  const duration = numberField(value, "duration_ticks");
  const velocity = numberField(value, "velocity");
  if (pitch === null || start === null || duration === null || velocity === null) return null;
  const note: Note = {
    id: stringField(value, "id") ?? undefined,
    pitch,
    start_tick: start,
    duration_ticks: duration,
    velocity,
    articulation: stringField(value, "articulation") ?? undefined,
  };
  const slide = value["slide"];
  if (isRecord(slide)) {
    const toPitch = numberField(slide, "to_pitch");
    const slideDuration = numberField(slide, "duration_ticks");
    if (toPitch !== null && slideDuration !== null) {
      note.slide = { to_pitch: toPitch, duration_ticks: slideDuration };
    }
  }
  return note;
}

/**
 * Parse project text into the view fields the shell UI displays.
 * The authoritative check stays in the Rust validator; this only guards rendering.
 */
export function parseProject(text: string): ParsedProject {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch (error) {
    return { project: null, error: error instanceof Error ? error.message : String(error) };
  }
  if (!isRecord(value)) return { project: null, error: "Project JSON must be an object." };

  // Exported manifests carry their own `format`; name the project file to open instead.
  const format = stringField(value, "format");
  if (format === "okameinko-adaptive") {
    const id = stringField(value, "project_id") ?? "project";
    return {
      project: null,
      error: `This is an adaptive package manifest, not a project. Open the project JSON that contains schema_version, not ${id}.adaptive.json.`,
    };
  }
  if (format === "okameinko-wav") {
    const id = stringField(value, "project_id") ?? "project";
    return {
      project: null,
      error: `This is a WAV export manifest, not a project. Open the project JSON that contains schema_version, not ${id}.manifest.json.`,
    };
  }

  const signature = value["time_signature"];
  const key = value["key"];
  const metadata = value["metadata"];
  const tracks = value["tracks"];
  const schemaVersion = stringField(value, "schema_version");
  if (!schemaVersion) return { project: null, error: "Missing schema_version." };
  if (!isRecord(signature) || !isRecord(key) || !isRecord(metadata) || !Array.isArray(tracks)) {
    return { project: null, error: "Missing required project fields (time_signature/key/metadata/tracks)." };
  }
  const numerator = numberField(signature, "numerator");
  const denominator = numberField(signature, "denominator");
  const tonic = stringField(key, "tonic");
  const mode = stringField(key, "mode");
  const metadataVersion = stringField(metadata, "version");
  const source = metadata["source"];
  const sourceKind = isRecord(source) ? stringField(source, "kind") : null;
  const ppq = numberField(value, "ppq");
  const tempo = numberField(value, "tempo");
  const lengthTicks = numberField(value, "length_ticks");
  if (
    numerator === null ||
    denominator === null ||
    !tonic ||
    !mode ||
    !metadataVersion ||
    !sourceKind ||
    ppq === null ||
    tempo === null ||
    lengthTicks === null ||
    ppq <= 0 ||
    tempo <= 0 ||
    lengthTicks < 1
  ) {
    return { project: null, error: "Project fields have unexpected types or ranges." };
  }

  const parsedTracks: Track[] = [];
  const trackErrors: string[] = [];
  tracks.forEach((raw, index) => {
    const parsed = parseTrack(raw, index);
    if (!parsed) return;
    if (parsed.error) trackErrors.push(parsed.error);
    parsedTracks.push(parsed.track);
  });

  const project: ProjectView = {
    schema_version: schemaVersion,
    id: stringField(value, "id") ?? "",
    title: stringField(value, "title") ?? "(untitled)",
    ppq,
    tempo,
    time_signature: { numerator, denominator },
    key: { tonic, mode },
    length_ticks: lengthTicks,
    metadata: { version: metadataVersion, source: { kind: sourceKind } },
    tracks: parsedTracks,
  };
  const loop = value["loop"];
  if (isRecord(loop)) {
    const start = numberField(loop, "start_tick");
    const end = numberField(loop, "end_tick");
    if (start !== null && end !== null) project.loop = { start_tick: start, end_tick: end };
  }
  const style = stringField(metadata, "style");
  if (style) project.metadata.style = style;
  // Stem grouping only needs id/name; bad entries are skipped, not fatal.
  // v1.2/v1.3 blocks and track.layer_id must not lose data: a malformed block/entry
  // becomes `invalid` and the exporter fails on it rather than treating it as absent
  // (adaptive-package.md §6.22, §6.29).
  const adaptive = value["adaptive"];
  const view: AdaptiveView = {};
  let invalid: string | undefined;
  if (isRecord(adaptive)) {
    const stems = adaptive["stems"];
    if (Array.isArray(stems)) {
      const parsedStems: Array<{ id: string; name: string }> = [];
      for (const raw of stems) {
        if (!isRecord(raw)) continue;
        const id = stringField(raw, "id");
        const name = stringField(raw, "name");
        if (id !== null && name !== null) parsedStems.push({ id, name });
      }
      view.stems = parsedStems;
    }
    const segments = parseSegmentBlock(adaptive["segments"]);
    if (segments.value) view.segments = segments.value;
    invalid ??= segments.error;
    const parameters = parseParameterBlock(adaptive["parameters"]);
    if (parameters.value) view.parameters = parameters.value;
    invalid ??= parameters.error;
    const transitions = parseTransitionBlock(adaptive["transitions"]);
    if (transitions.value) view.transitions = transitions.value;
    invalid ??= transitions.error;
    const layers = parseLayerBlock(adaptive["layers"]);
    if (layers.value) view.layers = layers.value;
    invalid ??= layers.error;
  }
  invalid ??= trackErrors[0];
  if (invalid !== undefined) view.invalid = invalid;
  if (Object.keys(view).length > 0) project.adaptive = view;
  // Section markers only need name/start_tick; bad entries are skipped, not fatal.
  const sections = value["sections"];
  if (Array.isArray(sections)) {
    project.sections = [];
    for (const raw of sections) {
      if (!isRecord(raw)) continue;
      const name = stringField(raw, "name");
      const start = numberField(raw, "start_tick");
      if (name !== null && start !== null) project.sections.push({ name, start_tick: start });
    }
  }
  return { project, error: null };
}

/** Ticks per bar from project timing, or null when the signature is unusable. */
export function barTicks(project: ProjectView): number | null {
  const scaled = project.ppq * project.time_signature.numerator * 4;
  const ticks = scaled / project.time_signature.denominator;
  return Number.isInteger(ticks) && ticks > 0 ? ticks : null;
}

/** Drop undefined fields so a patch never erases raw values it does not carry. */
function definedNoteFields(note: Note): Record<string, unknown> {
  return Object.fromEntries(Object.entries(note).filter(([, value]) => value !== undefined));
}

const SAFE_ID = /^[A-Za-z0-9_.-]{1,64}$/;

/** Trimmed instrument_ref that fits the schema (1–64 chars each), or null. */
function cleanInstrumentRef(raw: unknown): InstrumentRef | null {
  if (!isRecord(raw)) return null;
  const sourceId = stringField(raw, "source_id")?.trim() ?? "";
  const preset = stringField(raw, "preset")?.trim() ?? "";
  if (!sourceId || !preset || sourceId.length > 64 || preset.length > 64) return null;
  return { source_id: sourceId, preset };
}

/** Every string `id` anywhere in the raw document, to reject cross-category duplicates. */
function collectIds(value: unknown, ids: Set<string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectIds(item, ids);
    return;
  }
  if (!isRecord(value)) return;
  const id = value["id"];
  if (typeof id === "string") ids.add(id);
  for (const child of Object.values(value)) collectIds(child, ids);
}

function addTrackToJson(
  value: Record<string, unknown>,
  tracks: unknown[],
  patch: AddTrackPatch,
): string | null {
  if (!isRecord(patch.track)) return null;
  const id = stringField(patch.track, "id");
  const name = stringField(patch.track, "name")?.trim() ?? "";
  const role = stringField(patch.track, "role");
  const instrumentRef = cleanInstrumentRef(patch.track["instrument_ref"]);
  const rawNotes = patch.track["notes"];
  if (
    !id ||
    !SAFE_ID.test(id) ||
    !name ||
    name.length > 120 ||
    !role ||
    !(TRACK_ROLES as readonly string[]).includes(role) ||
    !instrumentRef ||
    !Array.isArray(rawNotes) ||
    rawNotes.some((note) => !isRecord(note))
  ) {
    return null;
  }
  const ids = new Set<string>();
  collectIds(value, ids);
  if (ids.has(id)) return null;
  tracks.push({
    id,
    name,
    role,
    instrument_ref: instrumentRef,
    notes: rawNotes.map((note) => definedNoteFields(note as Note)),
  });
  return JSON.stringify(value, null, 2);
}

function setInstrumentInJson(
  text: string,
  value: Record<string, unknown>,
  tracks: unknown[],
  patch: SetInstrumentPatch,
): string | null {
  const rawTrack = tracks.find(
    (raw): raw is Record<string, unknown> => isRecord(raw) && raw["id"] === patch.trackId,
  );
  if (!rawTrack) return null;
  const instrumentRef = cleanInstrumentRef(patch.instrument_ref);
  if (!instrumentRef) return null;
  const current = rawTrack["instrument_ref"];
  if (
    isRecord(current) &&
    current["source_id"] === instrumentRef.source_id &&
    current["preset"] === instrumentRef.preset
  ) {
    return text;
  }
  rawTrack["instrument_ref"] = instrumentRef;
  return JSON.stringify(value, null, 2);
}

function applyFallbackSourceToJson(
  text: string,
  value: Record<string, unknown>,
  tracks: unknown[],
  patch: FallbackSourcePatch,
): string | null {
  if (typeof patch.sourceId !== "string" || patch.sourceId === "") return null;
  let changed = false;
  for (const raw of tracks) {
    if (!isRecord(raw)) return null;
    const instrument = raw["instrument_ref"];
    if (!isRecord(instrument)) return null;
    const sourceId = instrument["source_id"];
    if (typeof sourceId !== "string") return null;
    if (sourceId !== patch.sourceId) continue;
    const role = raw["role"];
    raw["instrument_ref"] = {
      source_id: FALLBACK_SOURCE_ID,
      preset: fallbackPresetForRole(typeof role === "string" ? role : ""),
    };
    changed = true;
  }
  return changed ? JSON.stringify(value, null, 2) : text;
}

function addBarToJson(value: Record<string, unknown>, patch: AddBarPatch): string | null {
  const oldLength = value["length_ticks"];
  const newLength = patch.length_ticks;
  if (
    typeof oldLength !== "number" ||
    !Number.isSafeInteger(oldLength) ||
    oldLength < 1 ||
    typeof newLength !== "number" ||
    !Number.isSafeInteger(newLength) ||
    newLength <= oldLength
  ) {
    return null;
  }
  value["length_ticks"] = newLength;
  const loop = value["loop"];
  if (isRecord(loop) && loop["end_tick"] === oldLength) loop["end_tick"] = newLength;
  return JSON.stringify(value, null, 2);
}

const TONIC_PITCH_CLASSES: Record<string, number> = {
  C: 0,
  "C#": 1,
  Db: 1,
  D: 2,
  "D#": 3,
  Eb: 3,
  E: 4,
  F: 5,
  "F#": 6,
  Gb: 6,
  G: 7,
  "G#": 8,
  Ab: 8,
  A: 9,
  "A#": 10,
  Bb: 10,
  B: 11,
};

/** Nearest semitone shift between two legal tonics, in -5..+6. */
export function tonicDelta(from: string, to: string): number | null {
  const fromPc = TONIC_PITCH_CLASSES[from];
  const toPc = TONIC_PITCH_CLASSES[to];
  if (fromPc === undefined || toPc === undefined) return null;
  const diff = (toPc - fromPc + 12) % 12;
  return diff > 6 ? diff - 12 : diff;
}

/** Shift every note, slide target and track range on pitched tracks by `delta`. */
function transposePitchedTracks(value: Record<string, unknown>, delta: number): boolean {
  const tracks = value["tracks"];
  if (!Array.isArray(tracks)) return false;
  for (const rawTrack of tracks) {
    if (!isRecord(rawTrack)) return false;
    if (rawTrack["role"] === "percussion") continue;
    const notes = rawTrack["notes"];
    if (!Array.isArray(notes)) return false;
    for (const rawNote of notes) {
      if (!isRecord(rawNote)) return false;
      const pitch = integerField(rawNote, "pitch");
      if (pitch === null || pitch < 0 || pitch > 127) return false;
      const nextPitch = pitch + delta;
      if (nextPitch < 0 || nextPitch > 127) return false;
      rawNote["pitch"] = nextPitch;
      const slide = rawNote["slide"];
      if (slide !== undefined) {
        if (!isRecord(slide)) return false;
        const toPitch = integerField(slide, "to_pitch");
        if (toPitch === null || toPitch < 0 || toPitch > 127) return false;
        const nextToPitch = toPitch + delta;
        if (nextToPitch < 0 || nextToPitch > 127) return false;
        slide["to_pitch"] = nextToPitch;
      }
    }
    const range = rawTrack["range"];
    if (range !== undefined) {
      if (!isRecord(range)) return false;
      const min = integerField(range, "min_pitch");
      const max = integerField(range, "max_pitch");
      if (
        min === null ||
        max === null ||
        min < 0 ||
        min > 127 ||
        max < 0 ||
        max > 127
      ) {
        return false;
      }
      const nextMin = min + delta;
      const nextMax = max + delta;
      if (nextMin < 0 || nextMin > 127 || nextMax < 0 || nextMax > 127) return false;
      range["min_pitch"] = nextMin;
      range["max_pitch"] = nextMax;
    }
  }
  return true;
}

function setKeyInJson(
  text: string,
  value: Record<string, unknown>,
  patch: SetKeyPatch,
): string | null {
  const patchKey = patch.key;
  if (!isRecord(patchKey)) return null;
  const tonic = patchKey["tonic"];
  const mode = patchKey["mode"];
  if (
    typeof tonic !== "string" ||
    typeof mode !== "string" ||
    !(KEY_TONICS as readonly string[]).includes(tonic) ||
    !(KEY_MODES as readonly string[]).includes(mode)
  ) {
    return null;
  }
  const rawKey = value["key"];
  if (!isRecord(rawKey)) return null;
  if (rawKey["tonic"] === tonic && rawKey["mode"] === mode) return text;
  const oldTonic = rawKey["tonic"];
  const delta =
    typeof oldTonic === "string" && (KEY_TONICS as readonly string[]).includes(oldTonic)
      ? tonicDelta(oldTonic, tonic)
      : null;
  if (delta !== null && delta !== 0 && !transposePitchedTracks(value, delta)) return null;
  rawKey["tonic"] = tonic;
  rawKey["mode"] = mode;
  return JSON.stringify(value, null, 2);
}

function removeBarFromJson(
  value: Record<string, unknown>,
  patch: RemoveBarPatch,
): string | null {
  const rawPpq = value["ppq"];
  const signature = value["time_signature"];
  if (typeof rawPpq !== "number" || !Number.isFinite(rawPpq) || !isRecord(signature)) {
    return null;
  }
  const numerator = signature["numerator"];
  const denominator = signature["denominator"];
  if (
    typeof numerator !== "number" ||
    typeof denominator !== "number" ||
    !Number.isFinite(numerator) ||
    !Number.isFinite(denominator) ||
    denominator === 0
  ) {
    return null;
  }
  const barTicks = (rawPpq * numerator * 4) / denominator;
  if (!Number.isInteger(barTicks) || barTicks <= 0) return null;

  const oldLength = value["length_ticks"];
  const newLength = patch.length_ticks;
  if (
    typeof oldLength !== "number" ||
    !Number.isSafeInteger(oldLength) ||
    typeof newLength !== "number" ||
    !Number.isSafeInteger(newLength) ||
    newLength !== oldLength - barTicks ||
    newLength < barTicks
  ) {
    return null;
  }

  const tracks = value["tracks"];
  if (!Array.isArray(tracks)) return null;
  for (const rawTrack of tracks) {
    if (!isRecord(rawTrack)) return null;
    const notes = rawTrack["notes"];
    if (!Array.isArray(notes)) return null;
    const keptNotes: unknown[] = [];
    for (const rawNote of notes) {
      if (!isRecord(rawNote)) return null;
      const start = integerField(rawNote, "start_tick");
      const duration = integerField(rawNote, "duration_ticks");
      if (start === null || duration === null) return null;
      const slide = rawNote["slide"];
      const slideDuration = isRecord(slide) ? integerField(slide, "duration_ticks") : null;
      if (isRecord(slide) && slideDuration === null) return null;
      if (start >= newLength) continue;
      const maxDuration = newLength - start;
      rawNote["duration_ticks"] = Math.min(duration, maxDuration);
      if (isRecord(slide) && slideDuration !== null) {
        slide["duration_ticks"] = Math.min(slideDuration, maxDuration);
      }
      keptNotes.push(rawNote);
    }
    rawTrack["notes"] = keptNotes;
  }

  const deletedSectionIds = new Set<string>();
  const sections = value["sections"];
  if (sections !== undefined) {
    if (!Array.isArray(sections)) return null;
    const keptSections: unknown[] = [];
    for (const rawSection of sections) {
      if (!isRecord(rawSection)) return null;
      const id = rawSection["id"];
      const start = integerField(rawSection, "start_tick");
      const end = integerField(rawSection, "end_tick");
      if (typeof id !== "string" || start === null || end === null) return null;
      if (start >= newLength) {
        deletedSectionIds.add(id);
        continue;
      }
      const newEnd = end > newLength ? newLength : end;
      rawSection["end_tick"] = newEnd;
      const intensity = rawSection["intensity"];
      if (intensity !== undefined) {
        if (!isRecord(intensity)) return null;
        const points = intensity["points"];
        if (!Array.isArray(points)) return null;
        const keptPoints: unknown[] = [];
        for (const point of points) {
          if (!isRecord(point)) return null;
          const tick = integerField(point, "tick");
          if (tick === null) return null;
          if (tick > newEnd) continue;
          keptPoints.push(point);
        }
        if (keptPoints.length < 2) {
          delete rawSection["intensity"];
        } else {
          intensity["points"] = keptPoints;
        }
      }
      keptSections.push(rawSection);
    }
    value["sections"] = keptSections;
  }

  const deletedChordIds = new Set<string>();
  const harmony = value["harmony"];
  if (harmony !== undefined) {
    if (!isRecord(harmony)) return null;
    const chords = harmony["chords"];
    if (chords !== undefined) {
      if (!Array.isArray(chords)) return null;
      const keptChords: unknown[] = [];
      for (const rawChord of chords) {
        if (!isRecord(rawChord)) return null;
        const id = rawChord["id"];
        const start = integerField(rawChord, "start_tick");
        const duration = integerField(rawChord, "duration_ticks");
        if (typeof id !== "string" || start === null || duration === null) return null;
        if (start >= newLength) {
          deletedChordIds.add(id);
          continue;
        }
        rawChord["duration_ticks"] = Math.min(duration, newLength - start);
        const sectionId = rawChord["section_id"];
        if (typeof sectionId === "string" && deletedSectionIds.has(sectionId)) {
          delete rawChord["section_id"];
        }
        keptChords.push(rawChord);
      }
      harmony["chords"] = keptChords;
    }
    const progressions = harmony["progressions"];
    if (progressions !== undefined) {
      if (!Array.isArray(progressions)) return null;
      const keptProgressions: unknown[] = [];
      for (const rawProgression of progressions) {
        if (!isRecord(rawProgression)) return null;
        const chordIds = rawProgression["chord_ids"];
        if (!Array.isArray(chordIds)) return null;
        const keptChordIds: unknown[] = [];
        for (const chordId of chordIds) {
          if (typeof chordId !== "string") return null;
          if (!deletedChordIds.has(chordId)) keptChordIds.push(chordId);
        }
        if (keptChordIds.length === 0) continue;
        rawProgression["chord_ids"] = keptChordIds;
        keptProgressions.push(rawProgression);
      }
      harmony["progressions"] = keptProgressions;
    }
  }

  const loop = value["loop"];
  if (loop !== undefined) {
    if (!isRecord(loop)) return null;
    const start = integerField(loop, "start_tick");
    const end = integerField(loop, "end_tick");
    if (start === null || end === null) return null;
    const newEnd = end > newLength ? newLength : end;
    loop["end_tick"] = newEnd;
    loop["start_tick"] = start >= newEnd ? 0 : start;
  }

  const adaptive = value["adaptive"];
  if (adaptive !== undefined) {
    if (!isRecord(adaptive)) return null;
    const deletedSegmentIds = new Set<string>();
    const segments = adaptive["segments"];
    if (segments !== undefined) {
      if (!Array.isArray(segments)) return null;
      const keptSegments: unknown[] = [];
      for (const rawSegment of segments) {
        if (!isRecord(rawSegment)) return null;
        const id = rawSegment["id"];
        const start = integerField(rawSegment, "start_tick");
        const end = integerField(rawSegment, "end_tick");
        const sectionId = rawSegment["section_id"];
        if (
          typeof id !== "string" ||
          start === null ||
          end === null ||
          (sectionId !== undefined && typeof sectionId !== "string")
        ) {
          return null;
        }
        if (start >= newLength) {
          deletedSegmentIds.add(id);
          continue;
        }
        rawSegment["end_tick"] = end > newLength ? newLength : end;
        if (typeof sectionId === "string" && deletedSectionIds.has(sectionId)) {
          delete rawSegment["section_id"];
        }
        keptSegments.push(rawSegment);
      }
      adaptive["segments"] = keptSegments;
    }
    const transitions = adaptive["transitions"];
    if (transitions !== undefined) {
      if (!Array.isArray(transitions)) return null;
      const keptTransitions: unknown[] = [];
      for (const rawTransition of transitions) {
        if (!isRecord(rawTransition)) return null;
        const from = rawTransition["from_segment_id"];
        const to = rawTransition["to_segment_id"];
        if (typeof from !== "string" || typeof to !== "string") return null;
        if (deletedSegmentIds.has(from) || deletedSegmentIds.has(to)) continue;
        keptTransitions.push(rawTransition);
      }
      adaptive["transitions"] = keptTransitions;
    }
  }

  value["length_ticks"] = newLength;
  return JSON.stringify(value, null, 2);
}

function applyBatchNotesToJson(
  text: string,
  value: Record<string, unknown>,
  notes: unknown[],
  patch: BatchNotesPatch,
): string | null {
  const rawUpdates: unknown = patch.updates ?? [];
  const rawDeletes: unknown = patch.deletes ?? [];
  if (!Array.isArray(rawUpdates) || !Array.isArray(rawDeletes)) return null;
  if (rawUpdates.length === 0 && rawDeletes.length === 0) return text;

  const updates: Array<{ index: number; note: Record<string, unknown> }> = [];
  const updateIndexes = new Set<number>();
  for (const raw of rawUpdates) {
    if (!isRecord(raw)) return null;
    const index = raw["index"];
    const note = raw["note"];
    if (
      typeof index !== "number" ||
      !Number.isInteger(index) ||
      index < 0 ||
      index >= notes.length ||
      updateIndexes.has(index) ||
      !isRecord(note)
    ) {
      return null;
    }
    updateIndexes.add(index);
    updates.push({ index, note });
  }

  const deleteIndexes: number[] = [];
  const deleteSet = new Set<number>();
  for (const raw of rawDeletes) {
    if (
      typeof raw !== "number" ||
      !Number.isInteger(raw) ||
      raw < 0 ||
      raw >= notes.length ||
      deleteSet.has(raw) ||
      updateIndexes.has(raw)
    ) {
      return null;
    }
    deleteSet.add(raw);
    deleteIndexes.push(raw);
  }

  for (const { index } of updates) {
    if (!isRecord(notes[index])) return null;
  }

  for (const { index, note } of updates) {
    const current = notes[index] as Record<string, unknown>;
    notes[index] = { ...current, ...definedNoteFields(note as Note) };
  }
  deleteIndexes.sort((a, b) => b - a);
  for (const index of deleteIndexes) notes.splice(index, 1);
  return JSON.stringify(value, null, 2);
}

/**
 * Apply one edit patch to the raw project JSON. Note patches touch only the addressed
 * track's `notes` array; track/instrument/length patches touch only their target field.
 * Unparsed notes and unknown fields survive verbatim. Returns null when the text or
 * patch cannot be applied.
 */
export function applyProjectToJson(text: string, patch: ProjectPatch): string | null {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;

  if (patch.kind === "set_key") return setKeyInJson(text, value, patch);
  if (patch.kind === "remove_bar") return removeBarFromJson(value, patch);
  if (patch.kind === "add_bar") return addBarToJson(value, patch);

  const tracks = value["tracks"];
  if (!Array.isArray(tracks)) return null;
  if (patch.kind === "add_track") return addTrackToJson(value, tracks, patch);
  if (patch.kind === "set_instrument") {
    return setInstrumentInJson(text, value, tracks, patch);
  }
  if (patch.kind === "fallback_source") {
    return applyFallbackSourceToJson(text, value, tracks, patch);
  }

  const rawTrack = tracks.find(
    (raw): raw is Record<string, unknown> => isRecord(raw) && raw["id"] === patch.trackId,
  );
  if (!rawTrack || !Array.isArray(rawTrack["notes"])) return null;
  const notes = rawTrack["notes"] as unknown[];

  if (patch.kind === "batch_notes") {
    return applyBatchNotesToJson(text, value, notes, patch);
  }
  if (patch.kind === "add") {
    notes.push(definedNoteFields(patch.note));
  } else if (patch.kind === "update") {
    const raw = notes[patch.noteIndex];
    if (!isRecord(raw)) return null;
    notes[patch.noteIndex] = { ...raw, ...definedNoteFields(patch.note) };
  } else {
    if (patch.noteIndex < 0 || patch.noteIndex >= notes.length) return null;
    notes.splice(patch.noteIndex, 1);
  }
  return JSON.stringify(value, null, 2);
}

/**
 * Track ids whose raw `notes` count differs from the parsed view, i.e. the view
 * dropped at least one invalid note. Editing must be blocked for those tracks.
 */
export function findUnparsedNoteTracks(text: string, project: ProjectView): string[] {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return ["*"];
  }
  if (!isRecord(value) || !Array.isArray(value["tracks"])) return ["*"];
  const invalid: string[] = [];
  for (const raw of value["tracks"]) {
    if (!isRecord(raw)) continue;
    const id = stringField(raw, "id");
    const track = project.tracks.find((item) => item.id === id);
    if (!track) continue;
    const rawNotes = raw["notes"];
    if (!Array.isArray(rawNotes) || rawNotes.length !== track.notes.length) {
      invalid.push(track.id);
    }
  }
  return invalid;
}

/**
 * Pretty-print the project with `updated_at` refreshed, or return null when the text is
 * not a JSON object. Saving only downloads; disk writes stay in the desktop shell.
 */
export function stampUpdatedAt(text: string): string | null {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;
  value["updated_at"] = new Date().toISOString();
  return JSON.stringify(value, null, 2);
}
