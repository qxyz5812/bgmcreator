import type { ProjectView, Track } from "../project";

export type TrackSetting = {
  /** 0–1 linear gain, shown as 0–100% in the UI. */
  volume: number;
  mute: boolean;
  solo: boolean;
};

export type ScheduleNote = {
  trackId: string;
  pitch: number;
  frequency: number;
  velocity: number;
  role: string;
  sourceId: string;
  preset: string;
  /** Seconds from the start of the pass. */
  start: number;
  end: number;
};

export type SchedulePass = {
  notes: ScheduleNote[];
  /** Pass start in project seconds (intro is 0, repeats start at loop.start_tick). */
  start: number;
  end: number;
  duration: number;
};

export type Schedule = {
  /** First pass: always starts at tick 0, ends at loop end (contract §2). */
  first: SchedulePass;
  /** Repeated pass: [loop.start_tick, loop.end_tick). */
  repeat: SchedulePass;
  looping: boolean;
};

export type ScheduleOptions = {
  loop: boolean;
  trackSettings?: Record<string, TrackSetting>;
};

export function ticksToSeconds(ticks: number, ppq: number, tempo: number): number {
  return (ticks / ppq) * (60 / tempo);
}

export function secondsToTicks(seconds: number, ppq: number, tempo: number): number {
  return (seconds / 60) * tempo * ppq;
}

/** MIDI pitch to Hz, A4 (69) = 440. */
export function midiToFrequency(pitch: number): number {
  return 440 * 2 ** ((pitch - 69) / 12);
}

export function gainDbToVolume(gainDb: number | undefined): number {
  return 10 ** ((gainDb ?? 0) / 20);
}

const WAVEFORMS: Record<string, OscillatorType> = {
  melody: "triangle",
  pad: "sine",
  bass: "triangle",
  rhythm: "square",
  percussion: "square",
};

function ownLookup<T>(table: Record<string, T>, key: string): T | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}

/** Simple synth stand-in until real sound sources land (phase 2). */
export function waveformForRole(role: string): OscillatorType {
  return ownLookup(WAVEFORMS, role) ?? "sine";
}

const INSTRUMENT_WAVEFORMS: Record<string, Record<string, OscillatorType>> = {
  synth_8bit: {
    square_lead: "square",
    triangle_bass: "triangle",
    // Preview approximation: the real Rust synth renders noise for noise_perc.
    // Replace when the real 8-bit synth/samples land.
    noise_perc: "sawtooth",
  },
};

/**
 * Instrument-aware waveform; unknown sources/presets fall back to the role.
 * SF2/SFZ/WAV sources still use the role-based placeholder until real playback lands.
 */
export function waveformForInstrument(
  sourceId: string,
  preset: string,
  role: string,
): OscillatorType {
  const presets = ownLookup(INSTRUMENT_WAVEFORMS, sourceId);
  return (presets && ownLookup(presets, preset)) ?? waveformForRole(role);
}

/** Solo wins over mute: any soloed track plays, muted tracks are dropped otherwise. */
export function audibleTrackIds(
  tracks: Array<{ id: string; mute: boolean; solo: boolean }>,
): Set<string> {
  const soloed = tracks.filter((track) => track.solo);
  const audible = soloed.length > 0 ? soloed : tracks.filter((track) => !track.mute);
  return new Set(audible.map((track) => track.id));
}

export function defaultTrackSetting(track: Track): TrackSetting {
  return {
    volume: clamp01(gainDbToVolume(track.mixer?.gain_db)),
    mute: track.mixer?.mute ?? false,
    solo: track.mixer?.solo ?? false,
  };
}

export function defaultTrackSettings(project: ProjectView): Record<string, TrackSetting> {
  return Object.fromEntries(
    project.tracks.map((track) => [track.id, defaultTrackSetting(track)]),
  );
}

/** Effective per-track gains (0 when silent), used by the player for live mixing. */
export function trackMix(
  project: ProjectView,
  settings: Record<string, TrackSetting>,
): Record<string, number> {
  const resolved = resolveTracks(project, settings);
  const audible = audibleTrackIds(
    resolved.map(({ track, setting }) => ({
      id: track.id,
      mute: setting.mute,
      solo: setting.solo,
    })),
  );
  return Object.fromEntries(
    resolved.map(({ track, setting }) => [
      track.id,
      audible.has(track.id) ? clamp01(setting.volume) : 0,
    ]),
  );
}

/** Repeated loop window in ticks; falls back to the whole song when disabled or invalid. */
export function loopWindow(
  project: ProjectView,
  loopEnabled: boolean,
): { startTick: number; endTick: number } {
  const loop = project.loop;
  if (
    loopEnabled &&
    loop &&
    loop.start_tick >= 0 &&
    loop.end_tick > loop.start_tick &&
    loop.end_tick <= project.length_ticks
  ) {
    return { startTick: loop.start_tick, endTick: loop.end_tick };
  }
  return { startTick: 0, endTick: project.length_ticks };
}

export function buildSchedule(project: ProjectView, options: ScheduleOptions): Schedule {
  const repeatWindow = loopWindow(project, options.loop);
  const resolved = resolveTracks(project, options.trackSettings ?? {});
  const audible = audibleTrackIds(
    resolved.map(({ track, setting }) => ({
      id: track.id,
      mute: setting.mute,
      solo: setting.solo,
    })),
  );
  const firstEndTick = options.loop ? repeatWindow.endTick : project.length_ticks;
  return {
    first: makePass(project, resolved, audible, 0, firstEndTick),
    repeat: makePass(project, resolved, audible, repeatWindow.startTick, repeatWindow.endTick),
    looping: options.loop,
  };
}

function resolveTracks(
  project: ProjectView,
  settings: Record<string, TrackSetting>,
): Array<{ track: Track; setting: TrackSetting }> {
  return project.tracks.map((track) => ({
    track,
    setting: settings[track.id] ?? defaultTrackSetting(track),
  }));
}

function makePass(
  project: ProjectView,
  resolved: Array<{ track: Track; setting: TrackSetting }>,
  audible: Set<string>,
  startTick: number,
  endTick: number,
): SchedulePass {
  const notes: ScheduleNote[] = [];
  for (const { track } of resolved) {
    if (!audible.has(track.id)) continue;
    for (const note of track.notes) {
      if (note.start_tick < startTick || note.start_tick >= endTick) continue;
      const offset = note.start_tick - startTick;
      notes.push({
        trackId: track.id,
        pitch: note.pitch,
        frequency: midiToFrequency(note.pitch),
        velocity: note.velocity,
        role: track.role,
        sourceId: track.instrument_ref.source_id,
        preset: track.instrument_ref.preset,
        start: ticksToSeconds(offset, project.ppq, project.tempo),
        end: ticksToSeconds(offset + note.duration_ticks, project.ppq, project.tempo),
      });
    }
  }
  notes.sort((a, b) => a.start - b.start || b.pitch - a.pitch);
  const start = ticksToSeconds(startTick, project.ppq, project.tempo);
  const end = ticksToSeconds(endTick, project.ppq, project.tempo);
  return { notes, start, end, duration: Math.max(0, end - start) };
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}
