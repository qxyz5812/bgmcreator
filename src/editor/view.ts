import type { Track } from "../project";

export const TRACK_COLORS = [
  "var(--track-1)",
  "var(--track-2)",
  "var(--track-3)",
  "var(--track-4)",
  "var(--track-5)",
  "var(--track-6)",
];

export function trackColor(index: number): string {
  return TRACK_COLORS[index % TRACK_COLORS.length];
}

/** Visible pitch range: all notes ±2 semitones, clamped to MIDI 0–127. */
export function pitchRange(tracks: Track[]): { min: number; max: number } {
  let min = Infinity;
  let max = -Infinity;
  for (const track of tracks) {
    for (const note of track.notes) {
      min = Math.min(min, note.pitch);
      max = Math.max(max, note.pitch);
    }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return { min: 48, max: 72 };
  return { min: Math.max(0, min - 2), max: Math.min(127, max + 2) };
}

/** 1-based bar/beat for a tick position. */
export function barBeat(
  tick: number,
  barTicks: number | null,
  ppq: number,
): { bar: number; beat: number } {
  const barLength = barTicks ?? ppq * 4;
  const safe = Math.max(0, tick);
  return {
    bar: Math.floor(safe / barLength) + 1,
    beat: Math.floor((safe % barLength) / ppq) + 1,
  };
}
