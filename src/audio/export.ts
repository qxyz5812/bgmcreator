import type { ProjectView, Track } from "../project";
import {
  listSoundSources,
  type ProjectRenderResult,
  type SoundSourceSummary,
  type ValidationIssue,
} from "../tauri";
import { encodeMidi } from "./midi";
import { buildCreditsManifest, creditsFileName, type CreditsManifest } from "./credits";
import { MASTER_GAIN, scheduleNote } from "./player";
import {
  ExportBlockedError,
  exportTrackWarnings,
  externalPcmMap,
  hasExternalTracks,
  isDesktopRuntime,
  licenseGateIssues,
  loadProjectRender,
  pcmToAudioBuffer,
} from "./projectRender";
import {
  buildSchedule,
  gainDbToVolume,
  ticksToSeconds,
  trackMix,
  type TrackSetting,
} from "./schedule";
import { encodeWav } from "./wav";

export const EXPORT_SAMPLE_RATE = 44100;
export const EXPORT_CHANNELS = 2;
export const EXPORT_BIT_DEPTH = 16;
export const MAX_EXPORT_SECONDS = 600;

export type ExportLoop = {
  start_seconds: number;
  end_seconds: number;
  start_sample: number;
  end_sample: number;
};

export type ExportManifest = {
  format: "bgm-tools-wav";
  format_version: "1.0";
  project_id: string;
  project_schema_version: string;
  title: string;
  tempo: number;
  ppq: number;
  time_signature: { numerator: number; denominator: number };
  key: { tonic: string; mode: string };
  length_seconds: number;
  frames: number;
  sample_rate: number;
  channels: number;
  bit_depth: number;
  loop?: ExportLoop;
  files: { wav: string };
  created_at: string;
};

export type ProjectExport = {
  wav: Uint8Array<ArrayBuffer>;
  wavFile: string;
  manifest: ExportManifest;
  manifestFile: string;
  manifestJson: string;
  credits: CreditsManifest;
  creditsFile: string;
  creditsJson: string;
  warnings: ValidationIssue[];
};

/** One output stem; `track_ids` is `[track.id]` unless several tracks share a `stem_id`. */
export type AdaptiveStem = {
  id: string;
  name: string;
  role: string;
  file: string;
  track_ids: string[];
  default_volume: number;
};

/** One layer entry; `track_ids` are the tracks whose `layer_id` names this layer. */
export type AdaptiveLayer = {
  id: string;
  name: string;
  track_ids: string[];
};

export type AdaptiveSegment = {
  id: string;
  name: string;
  start_tick: number;
  end_tick: number;
  start_seconds: number;
  end_seconds: number;
  section_id?: string;
};

export type AdaptiveParameter = {
  id: string;
  name: string;
  min: number;
  max: number;
  default: number;
};

export type AdaptiveTransition = {
  id: string;
  from_segment_id: string;
  to_segment_id: string;
  kind: string;
  duration_ticks: number;
  duration_seconds: number;
};

export type AdaptiveManifest = {
  format: "bgm-tools-adaptive";
  format_version: "1.0" | "1.1" | "1.2" | "1.3";
  project_id: string;
  project_schema_version: string;
  title: string;
  tempo: number;
  ppq: number;
  time_signature: { numerator: number; denominator: number };
  key: { tonic: string; mode: string };
  length_seconds: number;
  frames: number;
  sample_rate: number;
  channels: number;
  bit_depth: number;
  loop?: ExportLoop;
  stems: AdaptiveStem[];
  layers?: AdaptiveLayer[];
  segments?: AdaptiveSegment[];
  parameters?: AdaptiveParameter[];
  transitions?: AdaptiveTransition[];
  created_at: string;
};

export type AdaptiveExport = {
  manifest: AdaptiveManifest;
  manifestFile: string;
  manifestJson: string;
  /** Grouped stems first (adaptive.stems order), then ungrouped tracks (project order). */
  stems: Array<{ file: string; wav: Uint8Array<ArrayBuffer> }>;
  credits: CreditsManifest;
  creditsFile: string;
  creditsJson: string;
  warnings: ValidationIssue[];
};

/** Test injection points; production callers leave these unset. */
export type ExportOptions = {
  desktop?: boolean;
  sources?: SoundSourceSummary[];
  renderResult?: ProjectRenderResult;
};

function renderFailureMessage(result: ProjectRenderResult): string {
  if (result.issues.length === 0) return "Sound source rendering failed.";
  const details = result.issues
    .map((issue) => `${issue.code}${issue.path ? ` (${issue.path})` : ""}: ${issue.message}`)
    .join("; ");
  return `Sound source rendering failed: ${details}`;
}

async function resolveExternalRender(
  project: ProjectView,
  options: ExportOptions,
): Promise<{
  external?: Map<string, Int16Array | null>;
  warnings: ValidationIssue[];
  sources?: SoundSourceSummary[];
}> {
  const desktop = options.desktop ?? isDesktopRuntime();
  if (!desktop || !hasExternalTracks(project)) {
    // Browser and built-in-only exports never call listSoundSources; an injected
    // list still feeds credits.
    return { warnings: [], sources: options.sources };
  }
  const sources = options.sources ?? (await listSoundSources()).sources;
  const blocked = licenseGateIssues(project, sources);
  if (blocked.length > 0) throw new ExportBlockedError(blocked);
  const result = options.renderResult ?? (await loadProjectRender(project));
  if (result === null) {
    throw new Error("The project changed while sound sources were rendering; please retry the export.");
  }
  if (!result.ok) throw new Error(renderFailureMessage(result));
  return {
    external: externalPcmMap(project, result),
    warnings: exportTrackWarnings(project, result),
    sources,
  };
}

export function projectDurationSeconds(project: ProjectView): number {
  return ticksToSeconds(project.length_ticks, project.ppq, project.tempo);
}

/**
 * Frames the offline render will produce, or a readable error when the song is
 * too long for one buffer.
 * shortcut: the whole song renders into a single offline buffer; a >10 min song
 * needs chunked or worker rendering before the cap can move.
 */
export function exportFrameCount(
  project: ProjectView,
  sampleRate = EXPORT_SAMPLE_RATE,
): number {
  const seconds = projectDurationSeconds(project);
  if (seconds > MAX_EXPORT_SECONDS) {
    throw new Error(
      `Project is ${seconds.toFixed(1)}s long; WAV export is capped at ${MAX_EXPORT_SECONDS / 60} minutes.`,
    );
  }
  return Math.max(1, Math.ceil(seconds * sampleRate));
}

/** Loop window in samples, half-open like the schema; null when there is no usable loop. */
export function loopSamples(
  project: ProjectView,
  sampleRate = EXPORT_SAMPLE_RATE,
): { startSample: number; endSample: number } | null {
  const loop = project.loop;
  if (
    !loop ||
    loop.start_tick < 0 ||
    loop.end_tick <= loop.start_tick ||
    loop.end_tick > project.length_ticks
  ) {
    return null;
  }
  return {
    startSample: Math.round(ticksToSeconds(loop.start_tick, project.ppq, project.tempo) * sampleRate),
    endSample: Math.round(ticksToSeconds(loop.end_tick, project.ppq, project.tempo) * sampleRate),
  };
}

export function exportFileNames(project: ProjectView): { wav: string; manifest: string } {
  const id = project.id || "project";
  return { wav: `${id}.wav`, manifest: `${id}.manifest.json` };
}

/** Throws when the project declares a loop that cannot be exported; a missing loop is linear. */
export function validateLoop(project: ProjectView): void {
  const loop = project.loop;
  if (!loop) return;
  if (
    loop.start_tick < 0 ||
    loop.end_tick <= loop.start_tick ||
    loop.end_tick > project.length_ticks
  ) {
    throw new Error(
      "Invalid loop: start_tick/end_tick must satisfy 0 <= start < end <= length_ticks.",
    );
  }
}

export function buildManifest(
  project: ProjectView,
  options: { sampleRate?: number; frames?: number; createdAt?: string } = {},
): ExportManifest {
  const sampleRate = options.sampleRate ?? EXPORT_SAMPLE_RATE;
  validateLoop(project);
  const manifest: ExportManifest = {
    format: "bgm-tools-wav",
    format_version: "1.0",
    project_id: project.id || "project",
    project_schema_version: project.schema_version,
    title: project.title,
    tempo: project.tempo,
    ppq: project.ppq,
    time_signature: { ...project.time_signature },
    key: { ...project.key },
    length_seconds: projectDurationSeconds(project),
    frames: options.frames ?? exportFrameCount(project, sampleRate),
    sample_rate: sampleRate,
    channels: EXPORT_CHANNELS,
    bit_depth: EXPORT_BIT_DEPTH,
    files: { wav: exportFileNames(project).wav },
    created_at: options.createdAt ?? new Date().toISOString(),
  };
  const loop = loopMetadata(project, sampleRate);
  if (loop) manifest.loop = loop;
  return manifest;
}

function loopMetadata(project: ProjectView, sampleRate: number): ExportLoop | undefined {
  const loop = loopSamples(project, sampleRate);
  if (!loop || !project.loop) return undefined;
  return {
    start_seconds: ticksToSeconds(project.loop.start_tick, project.ppq, project.tempo),
    end_seconds: ticksToSeconds(project.loop.end_tick, project.ppq, project.tempo),
    start_sample: loop.startSample,
    end_sample: loop.endSample,
  };
}

/** Renders `[0, length_ticks)` with the current session mix, exactly like the preview. */
export async function renderProject(
  project: ProjectView,
  settings: Record<string, TrackSetting>,
  external?: Map<string, Int16Array | null>,
): Promise<AudioBuffer> {
  const frames = exportFrameCount(project);
  if (typeof OfflineAudioContext === "undefined") {
    throw new Error("Offline audio rendering is not available in this environment.");
  }
  const context = new OfflineAudioContext(EXPORT_CHANNELS, frames, EXPORT_SAMPLE_RATE);
  const master = context.createGain();
  master.gain.value = MASTER_GAIN;
  master.connect(context.destination);

  const mix = trackMix(project, settings);
  const gains = new Map<string, GainNode>();
  // The live player smooths gain with setTargetAtTime (20 ms); here the target is
  // set directly. Steady state matches, the first ~20 ms is not bit-identical.
  const destinationFor = (trackId: string): GainNode => {
    let gain = gains.get(trackId);
    if (!gain) {
      gain = context.createGain();
      gain.gain.value = mix[trackId] ?? 0;
      gain.connect(master);
      gains.set(trackId, gain);
    }
    return gain;
  };

  const schedule = buildSchedule(project, { loop: false, trackSettings: settings });
  for (const note of schedule.first.notes) {
    if (external?.has(note.trackId)) continue;
    scheduleNote(context, destinationFor(note.trackId), note, note.start, note.end);
  }
  if (external) {
    for (const [trackId, pcm] of external) {
      if (!pcm) continue;
      const source = context.createBufferSource();
      source.buffer = pcmToAudioBuffer(context, pcm);
      source.connect(destinationFor(trackId));
      source.start(0);
    }
  }
  return context.startRendering();
}

export function encodeProjectWav(
  buffer: AudioBuffer,
  project: ProjectView,
): Uint8Array<ArrayBuffer> {
  validateLoop(project);
  const loop = loopSamples(project, buffer.sampleRate);
  return encodeWav(
    buffer,
    loop
      ? {
          loopSamples: {
            start: loop.startSample,
            end: Math.max(loop.startSample, loop.endSample - 1), // smpl end is inclusive
          },
        }
      : {},
  );
}

/** Full export: validates, renders, then packages the WAV payload plus its manifest. */
export async function exportProject(
  project: ProjectView,
  settings: Record<string, TrackSetting>,
  options: ExportOptions = {},
): Promise<ProjectExport> {
  validateLoop(project); // fail before rendering and before any download
  exportFrameCount(project); // 10-minute cap fails before source lookup/rendering
  const { external, warnings, sources } = await resolveExternalRender(project, options);
  const buffer = await renderProject(project, settings, external);
  const names = exportFileNames(project);
  const createdAt = new Date().toISOString();
  const manifest = buildManifest(project, { frames: buffer.length, createdAt });
  const credits = buildCreditsManifest(project, { sources, createdAt });
  return {
    wav: encodeProjectWav(buffer, project),
    wavFile: names.wav,
    manifest,
    manifestFile: names.manifest,
    manifestJson: JSON.stringify(manifest, null, 2),
    credits,
    creditsFile: creditsFileName(project),
    creditsJson: JSON.stringify(credits, null, 2),
    warnings,
  };
}

export function adaptiveManifestFile(project: ProjectView): string {
  return `${project.id || "project"}.adaptive.json`;
}

export function stemFileName(project: ProjectView, stemId: string): string {
  return `${project.id || "project"}.stem.${stemId}.wav`;
}

/** Mixer gain as a 0–1 default; session mute/solo/volume never reach a stem. */
export function stemDefaultVolume(track: Track): number {
  return Math.min(1, Math.max(0, gainDbToVolume(track.mixer?.gain_db)));
}

const SAFE_ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

function validateBlockId(label: string, id: string): void {
  if (!SAFE_ID_PATTERN.test(id)) {
    throw new Error(`${label}: id must be 1-64 characters of A-Z a-z 0-9 _ . -`);
  }
}

function validateBlockName(label: string, name: string): void {
  const length = [...name].length; // count code points like JSON Schema maxLength
  if (length < 1 || length > 120) {
    throw new Error(`${label}: name must be 1-120 characters.`);
  }
}

/**
 * Validate the optional adaptive metadata blocks (adaptive-package.md §6.18, §6.24,
 * §6.29). Any failure aborts the whole export; nothing is dropped, renamed or
 * degraded. Runs before render, even when `project.adaptive` is absent: a track
 * `layer_id` still has to resolve to a declared layer.
 */
export function validateAdaptiveBlocks(project: ProjectView): void {
  const adaptive = project.adaptive;
  if (adaptive?.invalid) throw new Error(adaptive.invalid);

  const layerIds = new Set<string>();
  if (adaptive?.layers && adaptive.layers.length > 0) {
    const seen = new Set<string>();
    adaptive.layers.forEach((layer, index) => {
      const label = `adaptive.layers[${index}] (id "${layer.id}")`;
      validateBlockId(label, layer.id);
      if (seen.has(layer.id)) throw new Error(`Duplicate adaptive layer id "${layer.id}".`);
      seen.add(layer.id);
      validateBlockName(label, layer.name);
      layerIds.add(layer.id);
    });
  }

  project.tracks.forEach((track, index) => {
    if (track.layer_id === undefined) return;
    if (typeof track.layer_id !== "string") {
      throw new Error(`tracks[${index}] (id "${track.id}"): "layer_id" must be a string.`);
    }
    if (!layerIds.has(track.layer_id)) {
      throw new Error(
        `Dangling layer_id "${track.layer_id}" on track "${track.id}": no adaptive.layers entry has that id.`,
      );
    }
  });

  if (!adaptive) return;

  const segmentIds = new Set<string>();
  if (adaptive.segments && adaptive.segments.length > 0) {
    const seen = new Set<string>();
    adaptive.segments.forEach((segment, index) => {
      const label = `adaptive.segments[${index}] (id "${segment.id}")`;
      validateBlockId(label, segment.id);
      if (seen.has(segment.id)) throw new Error(`Duplicate adaptive segment id "${segment.id}".`);
      seen.add(segment.id);
      validateBlockName(label, segment.name);
      if (
        !Number.isInteger(segment.start_tick) ||
        !Number.isInteger(segment.end_tick) ||
        !(segment.start_tick >= 0) ||
        !(segment.start_tick < segment.end_tick) ||
        !(segment.end_tick <= project.length_ticks)
      ) {
        throw new Error(
          `${label}: start_tick/end_tick must be integers with 0 <= start_tick < end_tick <= length_ticks.`,
        );
      }
      segmentIds.add(segment.id);
    });
  }

  if (adaptive.parameters && adaptive.parameters.length > 0) {
    const seen = new Set<string>();
    adaptive.parameters.forEach((parameter, index) => {
      const label = `adaptive.parameters[${index}] (id "${parameter.id}")`;
      validateBlockId(label, parameter.id);
      if (seen.has(parameter.id)) throw new Error(`Duplicate adaptive parameter id "${parameter.id}".`);
      seen.add(parameter.id);
      validateBlockName(label, parameter.name);
      if (![parameter.min, parameter.max, parameter.default].every((value) => Number.isFinite(value))) {
        throw new Error(`${label}: min/max/default must be finite numbers.`);
      }
      if (!(parameter.min <= parameter.default && parameter.default <= parameter.max)) {
        throw new Error(`${label}: min <= default <= max must hold.`);
      }
    });
  }

  if (adaptive.transitions && adaptive.transitions.length > 0) {
    if (segmentIds.size === 0) {
      throw new Error("adaptive.transitions requires adaptive.segments; no segments are defined.");
    }
    const seen = new Set<string>();
    adaptive.transitions.forEach((transition, index) => {
      const label = `adaptive.transitions[${index}] (id "${transition.id}")`;
      validateBlockId(label, transition.id);
      if (seen.has(transition.id)) throw new Error(`Duplicate adaptive transition id "${transition.id}".`);
      seen.add(transition.id);
      if (!segmentIds.has(transition.from_segment_id)) {
        throw new Error(
          `${label}: from_segment_id "${transition.from_segment_id}" does not match any segment id.`,
        );
      }
      if (!segmentIds.has(transition.to_segment_id)) {
        throw new Error(
          `${label}: to_segment_id "${transition.to_segment_id}" does not match any segment id.`,
        );
      }
      const kindLength = [...transition.kind].length;
      if (kindLength < 1 || kindLength > 32) {
        throw new Error(`${label}: kind must be 1-32 characters.`);
      }
      if (!Number.isInteger(transition.duration_ticks) || transition.duration_ticks < 0) {
        throw new Error(`${label}: duration_ticks must be a non-negative integer.`);
      }
    });
  }
}

function buildSegments(project: ProjectView): AdaptiveSegment[] | undefined {
  const segments = project.adaptive?.segments;
  if (!segments || segments.length === 0) return undefined;
  return segments.map((segment) => {
    const out: AdaptiveSegment = {
      id: segment.id,
      name: segment.name,
      start_tick: segment.start_tick,
      end_tick: segment.end_tick,
      start_seconds: ticksToSeconds(segment.start_tick, project.ppq, project.tempo),
      end_seconds: ticksToSeconds(segment.end_tick, project.ppq, project.tempo),
    };
    if (segment.section_id !== undefined) out.section_id = segment.section_id;
    return out;
  });
}

function buildParameters(project: ProjectView): AdaptiveParameter[] | undefined {
  const parameters = project.adaptive?.parameters;
  if (!parameters || parameters.length === 0) return undefined;
  return parameters.map((parameter) => ({
    id: parameter.id,
    name: parameter.name,
    min: parameter.min,
    max: parameter.max,
    default: parameter.default,
  }));
}

function buildTransitions(project: ProjectView): AdaptiveTransition[] | undefined {
  const transitions = project.adaptive?.transitions;
  if (!transitions || transitions.length === 0) return undefined;
  return transitions.map((transition) => ({
    id: transition.id,
    from_segment_id: transition.from_segment_id,
    to_segment_id: transition.to_segment_id,
    kind: transition.kind,
    duration_ticks: transition.duration_ticks,
    duration_seconds: ticksToSeconds(transition.duration_ticks, project.ppq, project.tempo),
  }));
}

function buildLayers(project: ProjectView): AdaptiveLayer[] | undefined {
  const layers = project.adaptive?.layers;
  if (!layers || layers.length === 0) return undefined;
  const out: AdaptiveLayer[] = [];
  for (const layer of layers) {
    const trackIds = project.tracks
      .filter((track) => track.layer_id === layer.id)
      .map((track) => track.id);
    if (trackIds.length === 0) continue; // declared but unused: not an output layer
    out.push({ id: layer.id, name: layer.name, track_ids: trackIds });
  }
  return out.length > 0 ? out : undefined;
}

/** One rendered stem: a `stem_id` group, or a single ungrouped track. */
export type PlannedStem = {
  id: string;
  name: string;
  role: string;
  track_ids: string[];
  tracks: Track[];
  grouped: boolean;
};

/**
 * Split tracks into output stems (adaptive-package.md §5.4): grouped stems in
 * `adaptive.stems` order, then ungrouped tracks in `tracks` order. Empty groups
 * are dropped. Grouping mistakes are project data errors, so they throw here.
 */
export function planStems(project: ProjectView): PlannedStem[] {
  const declared = new Map<string, { name: string; tracks: Track[] }>();
  for (const stem of project.adaptive?.stems ?? []) {
    if (declared.has(stem.id)) {
      throw new Error(`Duplicate adaptive stem id "${stem.id}": stem ids must be unique.`);
    }
    declared.set(stem.id, { name: stem.name, tracks: [] });
  }

  const ungrouped: Track[] = [];
  for (const track of project.tracks) {
    if (track.stem_id === undefined) {
      ungrouped.push(track);
      continue;
    }
    const group = declared.get(track.stem_id);
    if (!group) {
      throw new Error(
        `Dangling stem_id "${track.stem_id}" on track "${track.id}": no adaptive.stems entry has that id.`,
      );
    }
    group.tracks.push(track);
  }
  for (const track of ungrouped) {
    if (declared.has(track.id)) {
      throw new Error(
        `Stem id "${track.id}" is declared in adaptive.stems but also names an ungrouped track; stem ids must be unique.`,
      );
    }
  }

  const plans: PlannedStem[] = [];
  for (const [id, { name, tracks }] of declared) {
    if (tracks.length === 0) continue; // declared but unused: not an output stem
    plans.push({
      id,
      name,
      role: tracks[0].role,
      track_ids: tracks.map((track) => track.id),
      tracks,
      grouped: true,
    });
  }
  for (const track of ungrouped) {
    plans.push({
      id: track.id,
      name: track.name,
      role: track.role,
      track_ids: [track.id],
      tracks: [track],
      grouped: false,
    });
  }
  return plans;
}

/** Enumeration order matters: the first failure aborts the export before any render. */
export function validateStems(project: ProjectView): void {
  validateLoop(project);
  validateAdaptiveBlocks(project);
  if (project.id !== "" && !SAFE_ID_PATTERN.test(project.id)) {
    throw new Error(
      `Invalid project id "${project.id}": must be 1-64 characters of A-Z a-z 0-9 _ . - (empty falls back to "project")`,
    );
  }
  if (project.tracks.length === 0) {
    throw new Error("Project has no tracks; nothing to export as stems.");
  }
  validateStemTrackIds(project);
  const stems = planStems(project);
  for (const stem of stems) {
    if (!SAFE_ID_PATTERN.test(stem.id)) {
      throw new Error(
        `Invalid stem id "${stem.id}": stem file names need 1-64 characters of A-Z a-z 0-9 _ . -`,
      );
    }
  }
  // Godot AudioStreamSynchronized takes at most 32 streams; grouping lowers the count.
  if (stems.length > 32) {
    throw new Error(
      `Too many output stems (${stems.length}): 32 is the Godot AudioStreamSynchronized limit; group tracks with track.stem_id to lower the count.`,
    );
  }
}

/** Stem file names embed track ids: ids must be safe and unique, no substitution. */
export function validateStemTrackIds(project: ProjectView): void {
  const seen = new Set<string>();
  for (const track of project.tracks) {
    if (!SAFE_ID_PATTERN.test(track.id)) {
      throw new Error(
        `Invalid track id "${track.id}": stem file names need 1-64 characters of A-Z a-z 0-9 _ . -`,
      );
    }
    if (seen.has(track.id)) {
      throw new Error(`Duplicate track id "${track.id}": stem track ids must be unique.`);
    }
    seen.add(track.id);
  }
}

export function buildAdaptiveManifest(
  project: ProjectView,
  options: { sampleRate?: number; frames?: number; createdAt?: string } = {},
): AdaptiveManifest {
  const sampleRate = options.sampleRate ?? EXPORT_SAMPLE_RATE;
  validateStems(project);
  const plans = planStems(project);
  const segments = buildSegments(project);
  const parameters = buildParameters(project);
  const transitions = buildTransitions(project);
  const layers = buildLayers(project);
  const hasBlocks = segments !== undefined || parameters !== undefined || transitions !== undefined;
  const manifest: AdaptiveManifest = {
    format: "bgm-tools-adaptive",
    // Non-empty layers mean 1.3; else any non-empty v1.2 block means 1.2; else any
    // grouped stem means 1.1; else 1.0.
    format_version:
      layers !== undefined
        ? "1.3"
        : hasBlocks
          ? "1.2"
          : plans.some((plan) => plan.grouped)
            ? "1.1"
            : "1.0",
    project_id: project.id || "project",
    project_schema_version: project.schema_version,
    title: project.title,
    tempo: project.tempo,
    ppq: project.ppq,
    time_signature: { ...project.time_signature },
    key: { ...project.key },
    length_seconds: projectDurationSeconds(project),
    frames: options.frames ?? exportFrameCount(project, sampleRate),
    sample_rate: sampleRate,
    channels: EXPORT_CHANNELS,
    bit_depth: EXPORT_BIT_DEPTH,
    stems: plans.map((plan) => ({
      id: plan.id,
      name: plan.name,
      role: plan.role,
      file: stemFileName(project, plan.id),
      track_ids: [...plan.track_ids],
      // A grouped stem bakes each track's gain, so the consumer applies only 1.0.
      default_volume: plan.grouped ? 1 : stemDefaultVolume(plan.tracks[0]),
    })),
    created_at: options.createdAt ?? new Date().toISOString(),
  };
  const loop = loopMetadata(project, sampleRate);
  if (loop) manifest.loop = loop;
  if (layers) manifest.layers = layers;
  if (segments) manifest.segments = segments;
  if (parameters) manifest.parameters = parameters;
  if (transitions) manifest.transitions = transitions;
  return manifest;
}

/**
 * Renders the given tracks over `[0, length_ticks)`, one gain node each, into the
 * shared master gain. Ungrouped stems pass gain 1 (their `mixer.gain_db` lives in
 * the manifest `default_volume`); grouped stems bake `stemDefaultVolume` so the
 * consumer applies only 1.0. Mute/solo state is ignored on purpose.
 */
async function renderStemTracks(
  project: ProjectView,
  entries: Array<{ track: Track; gain: number }>,
  external?: Map<string, Int16Array | null>,
): Promise<AudioBuffer> {
  const frames = exportFrameCount(project);
  if (typeof OfflineAudioContext === "undefined") {
    throw new Error("Offline audio rendering is not available in this environment.");
  }
  const context = new OfflineAudioContext(EXPORT_CHANNELS, frames, EXPORT_SAMPLE_RATE);
  const master = context.createGain();
  master.gain.value = MASTER_GAIN;
  master.connect(context.destination);

  const destinations = new Map<string, GainNode>();
  for (const { track, gain } of entries) {
    const node = context.createGain();
    node.gain.value = gain;
    node.connect(master);
    destinations.set(track.id, node);
  }

  const allAudible = Object.fromEntries(
    project.tracks.map((item) => [item.id, { volume: 1, mute: false, solo: false }]),
  );
  const schedule = buildSchedule(project, { loop: false, trackSettings: allAudible });
  for (const note of schedule.first.notes) {
    if (external?.has(note.trackId)) continue;
    const destination = destinations.get(note.trackId);
    if (destination) scheduleNote(context, destination, note, note.start, note.end);
  }
  if (external) {
    for (const { track } of entries) {
      if (!external.has(track.id)) continue;
      const pcm = external.get(track.id);
      if (!pcm) continue;
      const destination = destinations.get(track.id);
      if (!destination) continue;
      const source = context.createBufferSource();
      source.buffer = pcmToAudioBuffer(context, pcm);
      source.connect(destination);
      source.start(0);
    }
  }
  return context.startRendering();
}

/** One ungrouped track at unit gain, keeping only the shared master gain (v1.0 behavior). */
export async function renderStem(
  project: ProjectView,
  track: Track,
  external?: Map<string, Int16Array | null>,
): Promise<AudioBuffer> {
  return renderStemTracks(project, [{ track, gain: 1 }], external);
}

/** Stem WAVs use the full-song WAV layout, including the optional `smpl` chunk. */
export function encodeStemWav(
  buffer: AudioBuffer,
  project: ProjectView,
): Uint8Array<ArrayBuffer> {
  return encodeProjectWav(buffer, project);
}

/** Adaptive package: one stem WAV per planned stem plus the manifest that layers them. */
export async function exportStems(
  project: ProjectView,
  options: { onProgress?: (done: number, total: number) => void } & ExportOptions = {},
): Promise<AdaptiveExport> {
  validateStems(project); // fail before rendering and before any download
  exportFrameCount(project);
  const { external, warnings, sources } = await resolveExternalRender(project, options);
  if (typeof OfflineAudioContext === "undefined") {
    throw new Error("Offline audio rendering is not available in this environment.");
  }
  const plans = planStems(project);
  const total = plans.length;
  const stems: AdaptiveExport["stems"] = [];
  let frames: number | undefined;
  for (const [index, plan] of plans.entries()) {
    const entries = plan.tracks.map((track) => ({
      track,
      gain: plan.grouped ? stemDefaultVolume(track) : 1,
    }));
    const buffer = await renderStemTracks(project, entries, external);
    frames = buffer.length;
    stems.push({ file: stemFileName(project, plan.id), wav: encodeStemWav(buffer, project) });
    options.onProgress?.(index + 1, total);
  }
  const createdAt = new Date().toISOString();
  const manifest = buildAdaptiveManifest(project, { frames, createdAt });
  const credits = buildCreditsManifest(project, { sources, createdAt });
  return {
    manifest,
    manifestFile: adaptiveManifestFile(project),
    manifestJson: JSON.stringify(manifest, null, 2),
    stems,
    credits,
    creditsFile: creditsFileName(project),
    creditsJson: JSON.stringify(credits, null, 2),
    warnings,
  };
}

export type MidiExport = { midi: Uint8Array<ArrayBuffer>; file: string };

export function midiFileName(project: ProjectView): string {
  return `${project.id || "project"}.mid`;
}

/** Score-only export: no render, no session mix, mute/solo/volume ignored. */
export function exportMidi(project: ProjectView): MidiExport {
  validateLoop(project); // fail before any bytes are produced
  return { midi: encodeMidi(project), file: midiFileName(project) };
}
