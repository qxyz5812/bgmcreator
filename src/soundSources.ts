import type { Translate } from "./i18n";
import type { SoundSourceImportConflict, SoundSourceSummary } from "./tauri";

export type TrackReference = { id: string; name: string; sourceId: string };

function displayVersion(version: string, t: Translate): string {
  return version === "" ? t("unknownValue") : version;
}

/** Locally translated comparison label; `unknown` never implies a direction. */
export function comparisonLabel(comparison: string, t: Translate): string {
  switch (comparison) {
    case "newer":
      return t("comparisonNewer");
    case "older":
      return t("comparisonOlder");
    case "same":
      return t("comparisonSame");
    default:
      return t("comparisonUnknown");
  }
}

/** Confirmation text for overwriting existing sound sources (contract §10.8). */
export function formatConflictPrompt(
  conflicts: SoundSourceImportConflict[],
  t: Translate,
): string {
  const lines: string[] = [t("soundSourcesConflictPrompt")];
  for (const conflict of conflicts) {
    lines.push(
      t("soundSourcesConflictItem", { name: conflict.name, folder: conflict.folder }),
      `  ${t("soundSourcesConflictExisting", {
        version: displayVersion(conflict.existing.version, t),
        files: conflict.existing.file_count,
        bytes: conflict.existing.total_bytes,
      })}`,
      `  ${t("soundSourcesConflictIncoming", {
        version: displayVersion(conflict.incoming.version, t),
        files: conflict.incoming.file_count,
        bytes: conflict.incoming.total_bytes,
      })}`,
      `  ${t("soundSourcesConflictComparison", {
        comparison: comparisonLabel(conflict.comparison, t),
      })}`,
    );
  }
  lines.push("", t("soundSourcesOverwriteWarning"));
  return lines.join("\n");
}

/** Split comma-separated tag text into trimmed non-empty tags; empty input yields `[]`. */
export function parseTagInput(input: string): string[] {
  return input
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

/** Initial text shown in the tag editor for a source's tags. */
export function formatTagInput(tags: string[]): string {
  return tags.join(", ");
}

/** Canonical English tags offered as shortcuts while editing source tags. */
export const TAG_SUGGESTIONS: readonly string[] = [
  "piano",
  "strings",
  "brass",
  "woodwind",
  "synth",
  "drums",
  "bass",
  "pad",
  "lead",
  "warm",
  "bright",
  "soft",
  "dark",
  "orchestral",
  "chiptune",
  "ambient",
  "jazz",
  "cinematic",
];

/** Append one suggestion to the comma-separated draft unless already present. */
export function addTagToInput(input: string, tag: string): string {
  const next = tag.trim();
  if (next === "") return input;
  const existing = parseTagInput(input);
  if (existing.some((item) => item.toLowerCase() === next.toLowerCase())) return input;
  return formatTagInput([...existing, next]);
}

/** Preset selected initially: `default_preset` when listed, else the first preset, else "". */
export function initialPreset(
  source: Pick<SoundSourceSummary, "default_preset" | "presets">,
): string {
  if (
    source.default_preset !== "" &&
    source.presets.some((preset) => preset.id === source.default_preset)
  ) {
    return source.default_preset;
  }
  return source.presets[0]?.id ?? "";
}

export type SoundSourceGroupItem =
  | { kind: "source"; source: SoundSourceSummary }
  | { kind: "group"; group: string; sources: SoundSourceSummary[] };

/**
 * Group sources for the Sounds page (sound-source.md §10.8): scan in input
 * order; a non-empty `import_group` opens a group at its first source and
 * collects every source with the same group (keeping input order). Ungrouped
 * and built-in sources stay as plain rows in their original position.
 */
export function groupSoundSources(
  sources: readonly SoundSourceSummary[],
): SoundSourceGroupItem[] {
  const items: SoundSourceGroupItem[] = [];
  const groups = new Map<string, { kind: "group"; group: string; sources: SoundSourceSummary[] }>();
  for (const source of sources) {
    const group = source.import_group;
    if (group === "" || source.builtin || source.id === "synth_8bit") {
      items.push({ kind: "source", source });
      continue;
    }
    let entry = groups.get(group);
    if (!entry) {
      entry = { kind: "group", group, sources: [] };
      groups.set(group, entry);
      items.push(entry);
    }
    entry.sources.push(source);
  }
  return items;
}

const PREVIEW_MIME = "audio/wav";
const BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;

/** Data URL for a successful preview, or null when the mime/base64 payload is unusable. */
export function previewDataUrl(mime: string, audioBase64: string): string | null {
  if (mime.trim().toLowerCase() !== PREVIEW_MIME) return null;
  if (audioBase64.length % 4 !== 0 || !BASE64_PATTERN.test(audioBase64)) return null;
  return `data:${PREVIEW_MIME};base64,${audioBase64}`;
}

/** Confirmation text for deleting a managed source and its project fallback (contract §10.5). */
export function formatDeletePrompt(
  source: { id: string; name: string },
  affectedTracks: TrackReference[],
  t: Translate,
): string {
  const lines: string[] = [
    t("soundSourcesDeletePrompt", { name: source.name, id: source.id }),
  ];
  if (affectedTracks.length > 0) {
    const names = affectedTracks.map((track) => `${track.name} (${track.id})`).join(", ");
    lines.push(
      t("soundSourcesDeleteAffected", {
        count: affectedTracks.length,
        tracks: names,
      }),
    );
    lines.push(t("soundSourcesDeleteFallback"));
    lines.push(t("soundSourcesDeleteUndo"));
  } else {
    lines.push(t("soundSourcesDeleteNoReferences"));
    lines.push(t("soundSourcesDeleteIrreversible"));
  }
  return lines.join("\n");
}
