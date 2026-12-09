import type { ProjectView, Track } from "../project";
import { encodeMidi } from "./midi";
import { MASTER_GAIN, scheduleNote } from "./player";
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
};

/** v1: one track = one stem; `track_ids` has a single entry and stays an array for future grouping. */
export type AdaptiveStem = {
  id: string;
  name: string;
  role: string;
  file: string;
  track_ids: string[];
  default_volume: number;
};

export type AdaptiveManifest = {
  format: "bgm-tools-adaptive";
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
  stems: AdaptiveStem[];
  created_at: string;
};

export type AdaptiveExport = {
  manifest: AdaptiveManifest;
  manifestFile: string;
  manifestJson: string;
  /** In `project.tracks` order. */
  stems: Array<{ file: string; wav: Uint8Array<ArrayBuffer> }>;
};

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
    scheduleNote(context, destinationFor(note.trackId), note, note.start, note.end);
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
): Promise<ProjectExport> {
  validateLoop(project); // fail before rendering and before any download
  const buffer = await renderProject(project, settings);
  const names = exportFileNames(project);
  const manifest = buildManifest(project, { frames: buffer.length });
  return {
    wav: encodeProjectWav(buffer, project),
    wavFile: names.wav,
    manifest,
    manifestFile: names.manifest,
    manifestJson: JSON.stringify(manifest, null, 2),
  };
}

export function adaptiveManifestFile(project: ProjectView): string {
  return `${project.id || "project"}.adaptive.json`;
}

export function stemFileName(project: ProjectView, trackId: string): string {
  return `${project.id || "project"}.stem.${trackId}.wav`;
}

/** Mixer gain as a 0–1 default; session mute/solo/volume never reach a stem. */
export function stemDefaultVolume(track: Track): number {
  return Math.min(1, Math.max(0, gainDbToVolume(track.mixer?.gain_db)));
}

const SAFE_ID_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

/** Enumeration order matters: the first failure aborts the export before any render. */
export function validateStems(project: ProjectView): void {
  validateLoop(project);
  if (project.id !== "" && !SAFE_ID_PATTERN.test(project.id)) {
    throw new Error(
      `Invalid project id "${project.id}": must be 1-64 characters of A-Z a-z 0-9 _ . - (empty falls back to "project")`,
    );
  }
  if (project.tracks.length === 0) {
    throw new Error("Project has no tracks; nothing to export as stems.");
  }
  // Godot AudioStreamSynchronized takes at most 32 streams.
  if (project.tracks.length > 32) {
    throw new Error("Too many stems: 32 is the Godot AudioStreamSynchronized limit.");
  }
  validateStemTrackIds(project);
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
  const manifest: AdaptiveManifest = {
    format: "bgm-tools-adaptive",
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
    stems: project.tracks.map((track) => ({
      id: track.id,
      name: track.name,
      role: track.role,
      file: stemFileName(project, track.id),
      track_ids: [track.id],
      default_volume: stemDefaultVolume(track),
    })),
    created_at: options.createdAt ?? new Date().toISOString(),
  };
  const loop = loopMetadata(project, sampleRate);
  if (loop) manifest.loop = loop;
  return manifest;
}

/**
 * Renders one track over `[0, length_ticks)` at unit track gain, keeping only the
 * shared master gain. `mixer.gain_db` goes to the manifest `default_volume`, so
 * the consumer applies it once instead of the gain being baked in twice.
 * Mute/solo state is ignored on purpose so the game can layer stems itself.
 */
export async function renderStem(project: ProjectView, track: Track): Promise<AudioBuffer> {
  const frames = exportFrameCount(project);
  if (typeof OfflineAudioContext === "undefined") {
    throw new Error("Offline audio rendering is not available in this environment.");
  }
  const context = new OfflineAudioContext(EXPORT_CHANNELS, frames, EXPORT_SAMPLE_RATE);
  const master = context.createGain();
  master.gain.value = MASTER_GAIN;
  master.connect(context.destination);

  const gain = context.createGain();
  gain.gain.value = 1;
  gain.connect(master);

  const allAudible = Object.fromEntries(
    project.tracks.map((item) => [item.id, { volume: 1, mute: false, solo: false }]),
  );
  const schedule = buildSchedule(project, { loop: false, trackSettings: allAudible });
  for (const note of schedule.first.notes) {
    if (note.trackId === track.id) scheduleNote(context, gain, note, note.start, note.end);
  }
  return context.startRendering();
}

/** Stem WAVs use the full-song WAV layout, including the optional `smpl` chunk. */
export function encodeStemWav(
  buffer: AudioBuffer,
  project: ProjectView,
): Uint8Array<ArrayBuffer> {
  return encodeProjectWav(buffer, project);
}

/** Adaptive package: one stem WAV per track plus the manifest that layers them. */
export async function exportStems(
  project: ProjectView,
  options: { onProgress?: (done: number, total: number) => void } = {},
): Promise<AdaptiveExport> {
  validateStems(project); // fail before rendering and before any download
  if (typeof OfflineAudioContext === "undefined") {
    throw new Error("Offline audio rendering is not available in this environment.");
  }
  const total = project.tracks.length;
  const stems: AdaptiveExport["stems"] = [];
  let frames: number | undefined;
  for (const [index, track] of project.tracks.entries()) {
    const buffer = await renderStem(project, track);
    frames = buffer.length;
    stems.push({ file: stemFileName(project, track.id), wav: encodeStemWav(buffer, project) });
    options.onProgress?.(index + 1, total);
  }
  const manifest = buildAdaptiveManifest(project, { frames });
  return {
    manifest,
    manifestFile: adaptiveManifestFile(project),
    manifestJson: JSON.stringify(manifest, null, 2),
    stems,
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
