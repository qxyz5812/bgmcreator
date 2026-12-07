import type { ProjectView } from "../project";
import { MASTER_GAIN, scheduleNote } from "./player";
import {
  buildSchedule,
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
  const loop = loopSamples(project, sampleRate);
  if (loop && project.loop) {
    manifest.loop = {
      start_seconds: ticksToSeconds(project.loop.start_tick, project.ppq, project.tempo),
      end_seconds: ticksToSeconds(project.loop.end_tick, project.ppq, project.tempo),
      start_sample: loop.startSample,
      end_sample: loop.endSample,
    };
  }
  return manifest;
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
