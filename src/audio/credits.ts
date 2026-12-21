import type { ProjectView } from "../project";
import type { SoundSourceSummary } from "../tauri";

/** `credits.md` v1 (bgm-tools-credits). */
export type CreditsCommercialUse = "allowed" | "not_allowed" | "unknown";

export type CreditsSource = {
  source_id: string;
  name: string;
  version: string;
  license_name: string;
  license_url: string;
  license_attribution: string;
  commercial_use: CreditsCommercialUse;
  track_ids: string[];
};

export type CreditsManifest = {
  format: "bgm-tools-credits";
  format_version: "1.0";
  project_id: string;
  project_schema_version: string;
  title: string;
  created_at: string;
  sources: CreditsSource[];
};

export function creditsFileName(project: Pick<ProjectView, "id">): string {
  return `${project.id || "project"}.credits.json`;
}

const COMMERCIAL_USE: readonly string[] = ["allowed", "not_allowed", "unknown"];

function summaryCommercialUse(value: string): CreditsCommercialUse {
  return COMMERCIAL_USE.includes(value) ? (value as CreditsCommercialUse) : "unknown";
}

function buildCreditsSource(
  sourceId: string,
  trackIds: string[],
  summaries: Map<string, SoundSourceSummary>,
): CreditsSource {
  const summary = summaries.get(sourceId);
  if (summary) {
    return {
      source_id: sourceId,
      name: summary.name || sourceId,
      version: summary.version ?? "",
      license_name: summary.license_name ?? "",
      license_url: summary.license_url ?? "",
      license_attribution: summary.license_attribution ?? "",
      commercial_use: summaryCommercialUse(summary.commercial_use ?? ""),
      track_ids: trackIds,
    };
  }
  if (sourceId === "synth_8bit") {
    return {
      source_id: sourceId,
      name: "Built-in 8-bit Synth",
      version: "0.1.0",
      license_name: "Project license (TBD)",
      license_url: "",
      license_attribution: "",
      commercial_use: "allowed",
      track_ids: trackIds,
    };
  }
  return {
    source_id: sourceId,
    name: sourceId,
    version: "",
    license_name: "",
    license_url: "",
    license_attribution: "",
    commercial_use: "unknown",
    track_ids: trackIds,
  };
}

/**
 * Pure snapshot for `credits.md` §3: sources in id order, track ids in project
 * order, metadata priority summary > built-in synth fallback > unresolved fallback.
 */
export function buildCreditsManifest(
  project: ProjectView,
  options: { sources?: SoundSourceSummary[]; createdAt: string },
): CreditsManifest {
  const trackIdsBySource = new Map<string, string[]>();
  for (const track of project.tracks) {
    const sourceId = track.instrument_ref.source_id;
    const trackIds = trackIdsBySource.get(sourceId);
    if (trackIds) trackIds.push(track.id);
    else trackIdsBySource.set(sourceId, [track.id]);
  }
  // Duplicate summary ids keep the first entry, same as the license gate.
  const summaries = new Map<string, SoundSourceSummary>();
  for (const source of options.sources ?? []) {
    if (!summaries.has(source.id)) summaries.set(source.id, source);
  }
  return {
    format: "bgm-tools-credits",
    format_version: "1.0",
    project_id: project.id || "project",
    project_schema_version: project.schema_version,
    title: project.title,
    created_at: options.createdAt,
    sources: [...trackIdsBySource.keys()]
      .sort()
      .map((sourceId) =>
        buildCreditsSource(sourceId, trackIdsBySource.get(sourceId) ?? [], summaries),
      ),
  };
}
