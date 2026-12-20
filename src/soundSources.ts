import type { Translate } from "./i18n";
import type { SoundSourceImportConflict } from "./tauri";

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
