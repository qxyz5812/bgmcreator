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
  notes: Note[];
};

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
  metadata: { version: string; source: { kind: string }; style?: string };
  tracks: Track[];
};

export type ParsedProject = { project: ProjectView | null; error: string | null };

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

function parseTrack(value: unknown): Track | null {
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
  return track;
}

function parseNote(value: unknown): Note | null {
  if (!isRecord(value)) return null;
  const pitch = numberField(value, "pitch");
  const start = numberField(value, "start_tick");
  const duration = numberField(value, "duration_ticks");
  const velocity = numberField(value, "velocity");
  if (pitch === null || start === null || duration === null || velocity === null) return null;
  const note: Note = {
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
    tracks: tracks.map(parseTrack).filter((track): track is Track => track !== null),
  };
  const loop = value["loop"];
  if (isRecord(loop)) {
    const start = numberField(loop, "start_tick");
    const end = numberField(loop, "end_tick");
    if (start !== null && end !== null) project.loop = { start_tick: start, end_tick: end };
  }
  const style = stringField(metadata, "style");
  if (style) project.metadata.style = style;
  return { project, error: null };
}

/** Ticks per bar from project timing, or null when the signature is unusable. */
export function barTicks(project: ProjectView): number | null {
  const scaled = project.ppq * project.time_signature.numerator * 4;
  const ticks = scaled / project.time_signature.denominator;
  return Number.isInteger(ticks) && ticks > 0 ? ticks : null;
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
