type TrackLike = { id: string; name: string; notes: unknown[] };

type ProjectLike = {
  tempo: number | null;
  length: number | null;
  tracks: TrackLike[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseView(text: string): ProjectLike | null {
  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    return null;
  }
  if (!isRecord(value) || !Array.isArray(value["tracks"])) return null;
  const tracks: TrackLike[] = [];
  for (const raw of value["tracks"]) {
    if (!isRecord(raw) || typeof raw["id"] !== "string") return null;
    const notes = raw["notes"];
    tracks.push({
      id: raw["id"],
      name: typeof raw["name"] === "string" ? raw["name"] : raw["id"],
      notes: Array.isArray(notes) ? notes : [],
    });
  }
  return {
    tempo: typeof value["tempo"] === "number" ? value["tempo"] : null,
    length: typeof value["length_ticks"] === "number" ? value["length_ticks"] : null,
    tracks,
  };
}

/** Multiset key that ignores note id and array order. */
function noteKey(note: unknown): string {
  if (!isRecord(note)) return JSON.stringify(note);
  const articulation = note["articulation"];
  return [
    note["pitch"],
    note["start_tick"],
    note["duration_ticks"],
    note["velocity"],
    articulation === undefined || articulation === null ? "" : articulation,
  ].join("|");
}

function diffNotes(before: unknown[], after: unknown[]): { added: number; removed: number } {
  const counts = new Map<string, number>();
  for (const note of before) {
    const key = noteKey(note);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let added = 0;
  for (const note of after) {
    const key = noteKey(note);
    const remaining = counts.get(key) ?? 0;
    if (remaining > 0) counts.set(key, remaining - 1);
    else added += 1;
  }
  let removed = 0;
  for (const remaining of counts.values()) removed += remaining;
  return { added, removed };
}

/**
 * Human-readable diff of two project texts for AI Modify results.
 * Compares tracks by id and notes as a multiset ignoring note ids/order.
 */
export function summarizeProjectChange(beforeJson: string, afterJson: string): string {
  const before = parseView(beforeJson);
  const after = parseView(afterJson);
  if (!before || !after) return "Project updated.";

  const parts: string[] = [];
  const beforeTracks = new Map(before.tracks.map((track) => [track.id, track]));
  const afterIds = new Set(after.tracks.map((track) => track.id));

  for (const track of after.tracks) {
    const previous = beforeTracks.get(track.id);
    if (!previous) {
      parts.push(`Added track "${track.name}"`);
      continue;
    }
    const { added, removed } = diffNotes(previous.notes, track.notes);
    if (added > 0 || removed > 0) {
      parts.push(`Track "${track.name}": +${added} / -${removed} notes`);
    }
  }
  for (const track of before.tracks) {
    if (!afterIds.has(track.id)) parts.push(`Removed track "${track.name}"`);
  }
  if (before.tempo !== null && after.tempo !== null && before.tempo !== after.tempo) {
    parts.push(`Tempo ${before.tempo} → ${after.tempo} BPM`);
  }
  if (before.length !== null && after.length !== null && before.length !== after.length) {
    parts.push(`Length ${before.length} → ${after.length} ticks`);
  }
  return parts.length > 0 ? parts.join("; ") : "No note changes detected.";
}
