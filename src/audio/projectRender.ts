import type { ProjectView, Track } from "../project";
import {
  isTauri,
  renderProjectTracks,
  type ProjectRenderResult,
  type ValidationIssue,
} from "../tauri";

/** Safe in node tests: false when there is no window/Tauri runtime. */
export function isDesktopRuntime(): boolean {
  return typeof window !== "undefined" && isTauri();
}

export function isExternalTrack(track: Pick<Track, "instrument_ref">): boolean {
  return track.instrument_ref.source_id !== "synth_8bit";
}

export function hasExternalTracks(project: ProjectView): boolean {
  return project.tracks.some(isExternalTrack);
}

/** The parsed ProjectView is the canonical snapshot shared with playback/export. */
export function renderCacheKey(project: ProjectView): string {
  return JSON.stringify(project);
}

type CachedRender = { key: string; result: ProjectRenderResult };
type InFlight = {
  key: string;
  generation: number;
  promise: Promise<ProjectRenderResult | null>;
};

let cached: CachedRender | null = null;
let generation = 0;
let inFlight: InFlight | null = null;

export function getCachedProjectRender(project: ProjectView): ProjectRenderResult | null {
  const key = renderCacheKey(project);
  return cached && cached.key === key ? cached.result : null;
}

/**
 * Render once per project snapshot. A null result means this request was
 * cancelled or invalidated while it was in flight.
 */
export function loadProjectRender(project: ProjectView): Promise<ProjectRenderResult | null> {
  const key = renderCacheKey(project);
  if (cached && cached.key === key) return Promise.resolve(cached.result);
  if (inFlight && inFlight.key === key && inFlight.generation === generation) {
    return inFlight.promise;
  }

  const token = ++generation;
  const entry: InFlight = { key, generation: token, promise: Promise.resolve(null) };
  const promise = renderProjectTracks(key)
    .then((result) => {
      if (token !== generation) return null;
      if (result.ok) cached = { key, result };
      return result;
    })
    .finally(() => {
      if (inFlight === entry) inFlight = null;
    });
  entry.promise = promise;
  inFlight = entry;
  return promise;
}

export function invalidateProjectRender(): void {
  cached = null;
  generation += 1;
  inFlight = null;
}

/** Stop() drops in-flight renders but keeps the last finished cache entry. */
export function cancelPendingProjectRender(): void {
  generation += 1;
  inFlight = null;
}

export function pcmToFloat32(pcm: Int16Array): Float32Array {
  const samples = new Float32Array(pcm.length);
  for (let index = 0; index < pcm.length; index += 1) {
    const value = pcm[index];
    samples[index] = value < 0 ? value / 32768 : value / 32767;
  }
  return samples;
}

export function pcmToAudioBuffer(context: BaseAudioContext, pcm: Int16Array): AudioBuffer {
  const buffer = context.createBuffer(1, pcm.length, 44100);
  buffer.getChannelData(0).set(pcmToFloat32(pcm));
  return buffer;
}

/** Every external project track gets an entry; failed/missing tracks are silent (null). */
export function externalPcmMap(
  project: ProjectView,
  result: ProjectRenderResult,
): Map<string, Int16Array | null> {
  const byId = new Map(result.tracks.map((track) => [track.track_id, track]));
  const map = new Map<string, Int16Array | null>();
  for (const track of project.tracks) {
    if (!isExternalTrack(track)) continue;
    const rendered = byId.get(track.id);
    map.set(track.id, rendered && rendered.ok && rendered.pcm ? rendered.pcm : null);
  }
  return map;
}

/** One warning per external track whose render failed or is missing. */
export function exportTrackWarnings(
  project: ProjectView,
  result: ProjectRenderResult,
): ValidationIssue[] {
  const byId = new Map(result.tracks.map((track) => [track.track_id, track]));
  const warnings: ValidationIssue[] = [];
  project.tracks.forEach((track, index) => {
    if (!isExternalTrack(track)) return;
    const rendered = byId.get(track.id);
    if (rendered?.ok === true) return;
    const { source_id: sourceId, preset } = track.instrument_ref;
    const details = rendered
      ? rendered.issues.length > 0
        ? rendered.issues.map((issue) => `${issue.code}: ${issue.message}`).join("; ")
        : "render failed without details"
      : "renderer returned no result for this track";
    warnings.push({
      code: "W_INSTRUMENT_UNRESOLVED",
      path: `/tracks/${index}/instrument_ref`,
      message: `track '${track.id}' instrument '${sourceId}/${preset}' could not be rendered (${details})`,
      hint: "Install or repair the sound source, or change the track's instrument.",
    });
  });
  return warnings;
}
