import { secondsToTicks, ticksToSeconds } from "../audio/schedule";
import type { Note } from "../project";

export const ROW_HEIGHT = 10;
export const LABEL_WIDTH = 44;
export const HEADER_HEIGHT = 18;
export const PX_PER_SECOND = 96;
/** Right-edge hot zone for resizing, in SVG pixels. */
export const EDGE_PX = 6;
/** Minimum rendered width for a note box, in SVG pixels. */
export const MIN_NOTE_WIDTH = 2;

export type PitchRange = { min: number; max: number };
export type BoxRect = { left: number; top: number; right: number; bottom: number };
export type NoteBox = { x: number; y: number; width: number; height: number };
export type NoteGeometry = Pick<Note, "pitch" | "start_tick" | "duration_ticks">;

/** Roll height for the frozen pitch window. */
export function rollHeight(range: PitchRange): number {
  return HEADER_HEIGHT + (range.max - range.min + 1) * ROW_HEIGHT;
}

/** SVG x position for a tick. */
export function tickToX(tick: number, ppq: number, tempo: number): number {
  return LABEL_WIDTH + ticksToSeconds(tick, ppq, tempo) * PX_PER_SECOND;
}

/** SVG width for the project length. */
export function rollWidth(lengthTicks: number, ppq: number, tempo: number): number {
  return Math.max(560, Math.ceil(tickToX(lengthTicks, ppq, tempo)));
}

/** Nearest snapped tick for a ruler click x, clamped to the project and never NaN. */
export function seekTickAtX(
  x: number,
  ppq: number,
  tempo: number,
  snap: number,
  maxTick: number,
): number {
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(ppq) ||
    ppq <= 0 ||
    !Number.isFinite(tempo) ||
    tempo <= 0
  ) {
    return 0;
  }
  const limit = Number.isFinite(maxTick) ? Math.max(0, maxTick) : 0;
  const step = Number.isFinite(snap) && snap > 0 ? snap : 1;
  const raw = secondsToTicks((x - LABEL_WIDTH) / PX_PER_SECOND, ppq, tempo);
  const snapped = Math.round(raw / step) * step;
  return Math.min(limit, Math.max(0, snapped));
}

/** Shared render/hit geometry for one note in SVG user units. */
export function noteBox(
  note: NoteGeometry,
  range: PitchRange,
  ppq: number,
  tempo: number,
): NoteBox {
  return {
    x: tickToX(note.start_tick, ppq, tempo),
    y: HEADER_HEIGHT + (range.max - note.pitch) * ROW_HEIGHT + 1,
    width: Math.max(
      MIN_NOTE_WIDTH,
      ticksToSeconds(note.duration_ticks, ppq, tempo) * PX_PER_SECOND - 1,
    ),
    height: ROW_HEIGHT - 2,
  };
}

/** Normalize two drag corners into a left/top/right/bottom rectangle. */
export function normalizeBox(
  startX: number,
  startY: number,
  currentX: number,
  currentY: number,
): BoxRect {
  return {
    left: Math.min(startX, currentX),
    top: Math.min(startY, currentY),
    right: Math.max(startX, currentX),
    bottom: Math.max(startY, currentY),
  };
}

/** Edge-touching counts as intersecting, matching existing box selection. */
export function boxesIntersect(a: BoxRect, b: BoxRect): boolean {
  return a.left <= b.right && a.right >= b.left && a.top <= b.bottom && a.bottom >= b.top;
}

export function noteRect(
  note: NoteGeometry,
  range: PitchRange,
  ppq: number,
  tempo: number,
): BoxRect {
  const box = noteBox(note, range, ppq, tempo);
  return {
    left: box.x,
    top: box.y,
    right: box.x + box.width,
    bottom: box.y + box.height,
  };
}

/** Indices of notes whose rendered boxes intersect the selection box. */
export function notesInBox(
  notes: readonly NoteGeometry[],
  box: BoxRect,
  range: PitchRange,
  ppq: number,
  tempo: number,
): number[] {
  const hits: number[] = [];
  notes.forEach((note, index) => {
    if (boxesIntersect(box, noteRect(note, range, ppq, tempo))) hits.push(index);
  });
  return hits;
}
