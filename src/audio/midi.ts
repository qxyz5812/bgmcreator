/**
 * Standard MIDI File (format 1) encoder for `midi-export.md` v1. Pure: it reads
 * only the project view, so the same project always yields the same bytes.
 */

import type { ProjectView, Track } from "../project";

const TEXT_ENCODER = new TextEncoder();
const MAX_VLQ = 0x0fffffff;
const MAX_TRACK_BODY = 0xffffffff;
const MAX_TRACKS = 65535;
const MAX_PPQ = 32767;

/** Same-tick ordering: meta < note-off < note-on (`midi-export.md` §6.1). */
type EventKind = 0 | 1 | 2;

type TrackEvent = {
  tick: number;
  kind: EventKind;
  pitch: number;
  velocity: number;
  end: number;
  body: number[];
};

function vlq(value: number): number[] {
  if (!Number.isInteger(value) || value < 0 || value > MAX_VLQ) {
    throw new Error(`MIDI delta ${value} is outside 0..${MAX_VLQ}.`);
  }
  const bytes = [value & 0x7f];
  let rest = value >>> 7;
  while (rest > 0) {
    bytes.unshift((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  return bytes;
}

function uint32(value: number): number[] {
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

function meta(type: number, body: number[]): number[] {
  return [0xff, type, ...vlq(body.length), ...body];
}

function textMeta(type: number, text: string): number[] {
  return meta(type, Array.from(TEXT_ENCODER.encode(text)));
}

function marker(tick: number, text: string): TrackEvent {
  return { tick, kind: 0, pitch: 0, velocity: 0, end: 0, body: textMeta(0x06, text) };
}

function compareEvents(a: TrackEvent, b: TrackEvent): number {
  if (a.tick !== b.tick) return a.tick - b.tick;
  if (a.kind !== b.kind) return a.kind - b.kind;
  if (a.kind === 0) return 0; // stable sort keeps the write order for meta
  if (a.pitch !== b.pitch) return a.pitch - b.pitch;
  if (a.kind === 1) return 0;
  if (a.velocity !== b.velocity) return a.velocity - b.velocity;
  return a.end - b.end;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function trackEvents(track: Track): TrackEvent[] {
  const events: TrackEvent[] = [
    { tick: 0, kind: 0, pitch: 0, velocity: 0, end: 0, body: textMeta(0x03, track.name) },
  ];
  for (const note of track.notes) {
    const pitch = clamp(Math.round(note.pitch), 0, 127);
    const velocity = clamp(Math.round(note.velocity), 1, 127);
    const start = Math.max(0, Math.round(note.start_tick));
    const end = start + Math.max(1, Math.round(note.duration_ticks));
    events.push({ tick: start, kind: 2, pitch, velocity, end, body: [0x90, pitch, velocity] });
    events.push({ tick: end, kind: 1, pitch, velocity: 0, end, body: [0x80, pitch, 0] });
  }
  return events;
}

function tempoMicros(tempo: number): number {
  const micros = Math.round(60_000_000 / tempo);
  if (!(micros >= 1 && micros <= 0xffffff)) {
    throw new Error(`Tempo ${tempo} BPM cannot be encoded as a 3-byte MIDI tempo.`);
  }
  return micros;
}

function denominatorPower(denominator: number): number {
  const power = Math.log2(denominator);
  if (!Number.isInteger(power) || power < 0 || power > 255) {
    throw new Error(`Invalid time signature denominator ${denominator}: must be a power of two.`);
  }
  return power;
}

/** Same rule and message as the WAV path: only a present but unusable loop fails. */
function requireLoop(project: ProjectView): void {
  const loop = project.loop;
  if (!loop) return;
  if (loop.start_tick < 0 || loop.end_tick <= loop.start_tick || loop.end_tick > project.length_ticks) {
    throw new Error(
      "Invalid loop: start_tick/end_tick must satisfy 0 <= start < end <= length_ticks.",
    );
  }
}

function conductorEvents(project: ProjectView, micros: number): TrackEvent[] {
  const tempo = meta(0x51, [(micros >> 16) & 0xff, (micros >> 8) & 0xff, micros & 0xff]);
  const meter = meta(0x58, [
    project.time_signature.numerator,
    denominatorPower(project.time_signature.denominator),
    24, // MIDI clocks per quarter note
    8, // 32nd notes per quarter note
  ]);
  const events: TrackEvent[] = [
    { tick: 0, kind: 0, pitch: 0, velocity: 0, end: 0, body: tempo },
    { tick: 0, kind: 0, pitch: 0, velocity: 0, end: 0, body: meter },
  ];
  if (project.loop) events.push(marker(project.loop.start_tick, "bgm-tools:loop_start"));
  for (const section of project.sections ?? []) events.push(marker(section.start_tick, section.name));
  if (project.loop) events.push(marker(project.loop.end_tick, "bgm-tools:loop_end"));
  return events;
}

/** Sorted event stream plus EOT at `max(0, length_ticks, last event tick)`. */
function encodeTrack(events: TrackEvent[], lengthTicks: number): number[] {
  const sorted = [...events].sort(compareEvents);
  const body: number[] = [];
  let tick = 0;
  for (const event of sorted) {
    body.push(...vlq(event.tick - tick), ...event.body);
    tick = event.tick;
  }
  const end = Math.max(0, lengthTicks, tick);
  body.push(...vlq(end - tick), 0xff, 0x2f, 0x00);
  return body;
}

export function encodeMidi(project: ProjectView): Uint8Array<ArrayBuffer> {
  if (!Number.isInteger(project.ppq) || project.ppq < 1 || project.ppq > MAX_PPQ) {
    throw new Error(`Invalid ppq ${project.ppq}: must be an integer in 1..${MAX_PPQ}.`);
  }
  if (project.tracks.length > MAX_TRACKS - 1) {
    throw new Error(`Too many tracks: ${project.tracks.length} exceeds ${MAX_TRACKS - 1}.`);
  }
  const micros = tempoMicros(project.tempo);
  requireLoop(project);

  const bodies = [
    encodeTrack(conductorEvents(project, micros), project.length_ticks),
    ...project.tracks.map((track) => encodeTrack(trackEvents(track), project.length_ticks)),
  ];
  let total = 14;
  for (const body of bodies) {
    if (body.length > MAX_TRACK_BODY) {
      throw new Error(`MIDI track body exceeds ${MAX_TRACK_BODY} bytes.`);
    }
    total += 8 + body.length;
  }

  const bytes = new Uint8Array(total);
  bytes.set(
    [
      0x4d, 0x54, 0x68, 0x64, // "MThd"
      0, 0, 0, 6, // header body is always 6 bytes
      0, 1, // format 1
      (bodies.length >> 8) & 0xff, bodies.length & 0xff,
      (project.ppq >> 8) & 0xff, project.ppq & 0xff,
    ],
    0,
  );
  let offset = 14;
  for (const body of bodies) {
    bytes.set([0x4d, 0x54, 0x72, 0x6b], offset); // "MTrk"
    bytes.set(uint32(body.length), offset + 4);
    bytes.set(body, offset + 8);
    offset += 8 + body.length;
  }
  return bytes;
}
