import { pcmToAudioBuffer } from "./projectRender";
import {
  waveformForInstrument,
  type Schedule,
  type ScheduleNote,
} from "./schedule";

const LOOKAHEAD_SECONDS = 0.25;
const PUMP_MS = 100;
const START_DELAY_SECONDS = 0.08;
const VOICE_GAIN = 0.22;
const ATTACK_SECONDS = 0.01;
const RELEASE_SECONDS = 0.08;
const STOP_GRACE_SECONDS = 0.1;

export const MASTER_GAIN = 0.9;

/** Explicit external-buffer loop window; `end: null` loops the whole buffer. */
export type PlaybackLoop = { start: number; end: number | null };

type Voice = { osc: OscillatorNode; gain: GainNode };

/**
 * Builds one voice graph. Shared by the live player and the offline WAV render so
 * the export sounds like the preview.
 */
export function scheduleNote(
  context: BaseAudioContext,
  destination: AudioNode,
  note: Pick<ScheduleNote, "role" | "sourceId" | "preset" | "frequency" | "velocity">,
  start: number,
  end: number,
): Voice {
  const osc = context.createOscillator();
  const gain = context.createGain();
  osc.type = waveformForInstrument(note.sourceId, note.preset, note.role);
  osc.frequency.value = note.frequency;

  const peak = Math.max(0.0001, (note.velocity / 127) * VOICE_GAIN);
  const t0 = Math.max(start, context.currentTime);
  const noteEnd = Math.max(end, t0 + 0.05);
  const attackEnd = Math.min(t0 + ATTACK_SECONDS, noteEnd);
  const releaseStart = Math.max(attackEnd, noteEnd - RELEASE_SECONDS);
  const releaseEnd = Math.max(releaseStart + 0.02, noteEnd);
  gain.gain.setValueAtTime(0, t0);
  gain.gain.linearRampToValueAtTime(peak, attackEnd);
  gain.gain.setValueAtTime(peak, releaseStart);
  gain.gain.linearRampToValueAtTime(0, releaseEnd);

  osc.connect(gain);
  gain.connect(destination);
  osc.start(t0);
  osc.stop(releaseEnd + 0.01);
  return { osc, gain };
}

/**
 * Lookahead Web Audio player.
 *
 * Timeline: pass 0 is the intro `[0, loop.end_tick)`, later passes repeat
 * `[loop.start_tick, loop.end_tick)`. Pass starts are always computed from
 * `startTime`, so loop cycles never accumulate drift.
 *
 * The scheduling cursor only moves forward; `scheduledUntil` records the
 * absolute time already covered so a live mix update can resume after it
 * without re-triggering notes inside the lookahead window.
 *
 * shortcut: notes are scheduled ~250 ms ahead, so a mix change misses at most
 * one lookahead window of new notes; revisit for sample-accurate switching.
 */
export class AudioPlayer {
  /** Called when the AudioContext cannot be created or resumed. */
  onError: (() => void) | null = null;

  private context: AudioContext | null = null;
  private master: GainNode | null = null;
  private trackGains = new Map<string, GainNode>();
  private voices = new Set<Voice>();
  private externalSources = new Set<AudioBufferSourceNode>();
  private externalTrackIds = new Set<string>();
  private schedule: Schedule | null = null;
  private startTime = 0;
  private passIndex = 0;
  private noteIndex = 0;
  private scheduledUntil = Number.NEGATIVE_INFINITY;
  private timer: number | null = null;

  get playing(): boolean {
    return this.timer !== null;
  }

  /** Create/resume the AudioContext inside a user gesture; false when audio is unavailable. */
  prepare(): boolean {
    try {
      const context = this.ensureContext();
      void context.resume().catch(() => this.fail());
      return true;
    } catch {
      this.fail();
      return false;
    }
  }

  /** Must be called from a user gesture. Returns false when audio is unavailable. */
  start(
    schedule: Schedule,
    mix: Record<string, number>,
    external?: Map<string, Int16Array | null>,
    loop?: PlaybackLoop | null,
  ): boolean {
    if (!this.prepare()) return false;
    const context = this.context!;
    this.stopTimer();
    this.stopVoices();
    this.schedule = schedule;
    this.externalTrackIds = new Set(external?.keys() ?? []);
    this.applyMix(mix);
    this.startTime = context.currentTime + START_DELAY_SECONDS;
    this.passIndex = 0;
    this.noteIndex = 0;
    this.scheduledUntil = Number.NEGATIVE_INFINITY;
    this.startExternal(external, loop);
    this.timer = setInterval(() => this.pump(), PUMP_MS);
    this.pump();
    return true;
  }

  /** Swap schedule or mix mid-playback: mute/solo/volume take effect immediately. */
  update(schedule: Schedule, mix: Record<string, number>): void {
    this.schedule = schedule;
    if (this.context) this.applyMix(mix);
    if (this.timer === null) return;
    const next = this.nextEvent();
    this.passIndex = next.pass;
    this.noteIndex = next.index;
  }

  stop(): void {
    this.stopTimer();
    this.stopVoices();
    this.schedule = null;
    this.externalTrackIds = new Set();
  }

  dispose(): void {
    this.stop();
    try {
      void this.context?.close();
    } catch {
      // context already closed
    }
    this.context = null;
    this.master = null;
    this.trackGains.clear();
  }

  /** Project seconds of the playhead, or 0 when stopped. */
  position(): number {
    if (!this.context || !this.schedule || this.timer === null) return 0;
    const elapsed = this.context.currentTime - this.startTime;
    if (elapsed <= 0) return 0;
    const { first, repeat, looping } = this.schedule;
    if (!looping || elapsed < first.duration) return Math.min(elapsed, first.duration);
    if (repeat.duration <= 0) return repeat.start;
    return repeat.start + ((elapsed - first.duration) % repeat.duration);
  }

  private fail(): void {
    this.stopTimer();
    this.stopVoices();
    this.schedule = null;
    this.externalTrackIds = new Set();
    this.onError?.();
  }

  private ensureContext(): AudioContext {
    if (!this.context) {
      const context = new AudioContext();
      const master = context.createGain();
      master.gain.value = MASTER_GAIN;
      master.connect(context.destination);
      this.context = context;
      this.master = master;
    }
    return this.context;
  }

  private pump(): void {
    const context = this.context;
    const schedule = this.schedule;
    if (!context || !schedule || this.timer === null) return;
    const now = context.currentTime;
    const horizon = now + LOOKAHEAD_SECONDS;
    if (this.startTime > horizon) return;
    if (!schedule.looping && now >= this.startTime + schedule.first.duration + STOP_GRACE_SECONDS) {
      this.stop();
      return;
    }

    for (let guard = 0; guard < 1000; guard += 1) {
      const notes = this.notesOf(this.passIndex);
      if (this.noteIndex >= notes.length) {
        if (!schedule.looping) break;
        this.passIndex += 1;
        this.noteIndex = 0;
        continue;
      }
      const note = notes[this.noteIndex];
      const passStart = this.passStart(this.passIndex);
      const start = passStart + note.start;
      if (start > horizon) break;
      const end = passStart + note.end;
      if (end > now) this.startVoice(note, start, end);
      this.noteIndex += 1;
    }
    this.scheduledUntil = horizon;
  }

  /**
   * Cursor for the first event that was never scheduled: everything at or
   * before `scheduledUntil` has already been handed to the audio clock.
   */
  private nextEvent(): { pass: number; index: number } {
    const schedule = this.schedule;
    if (!schedule) return { pass: 0, index: 0 };
    if (!Number.isFinite(this.scheduledUntil) || this.scheduledUntil <= this.startTime) {
      return { pass: 0, index: 0 };
    }
    const pass = this.passAt(this.scheduledUntil);
    const notes = this.notesOf(pass);
    const passStart = this.passStart(pass);
    const index = notes.findIndex((note) => passStart + note.start > this.scheduledUntil);
    if (index !== -1) return { pass, index };
    if (!schedule.looping) return { pass, index: notes.length };
    return { pass: pass + 1, index: 0 };
  }

  private passAt(time: number): number {
    const schedule = this.schedule;
    if (!schedule) return 0;
    const elapsed = time - this.startTime;
    if (!schedule.looping || elapsed < schedule.first.duration) return 0;
    const repeat = schedule.repeat;
    if (repeat.duration <= 0) return 1;
    return 1 + Math.floor((elapsed - schedule.first.duration) / repeat.duration);
  }

  private notesOf(pass: number): ScheduleNote[] {
    return pass === 0 ? this.schedule!.first.notes : this.schedule!.repeat.notes;
  }

  private passStart(pass: number): number {
    const schedule = this.schedule!;
    if (pass === 0) return this.startTime;
    return this.startTime + schedule.first.duration + (pass - 1) * schedule.repeat.duration;
  }

  private startVoice(note: ScheduleNote, start: number, end: number): void {
    const context = this.context;
    if (!context || this.externalTrackIds.has(note.trackId)) return;
    const voice = scheduleNote(context, this.trackGain(note.trackId), note, start, end);
    this.voices.add(voice);
    voice.osc.onended = () => {
      this.voices.delete(voice);
      voice.osc.disconnect();
      voice.gain.disconnect();
    };
  }

  private startExternal(
    external?: Map<string, Int16Array | null>,
    loop?: PlaybackLoop | null,
  ): void {
    const context = this.context;
    const schedule = this.schedule;
    if (!context || !schedule || !external) return;
    const effectiveLoop =
      loop === undefined
        ? schedule.looping
          ? {
              start: Math.round(schedule.repeat.start * 44100) / 44100,
              end: Math.round(schedule.first.end * 44100) / 44100,
            }
          : null
        : loop;
    for (const [trackId, pcm] of external) {
      if (!pcm) continue;
      const buffer = pcmToAudioBuffer(context, pcm);
      const source = context.createBufferSource();
      source.buffer = buffer;
      if (effectiveLoop) {
        source.loop = true;
        source.loopStart = effectiveLoop.start;
        source.loopEnd =
          effectiveLoop.end === null ? buffer.length / 44100 : effectiveLoop.end;
      } else {
        source.loop = false;
      }
      source.connect(this.trackGain(trackId));
      source.onended = () => {
        this.externalSources.delete(source);
        source.disconnect();
      };
      this.externalSources.add(source);
      source.start(this.startTime, 0);
    }
  }

  private trackGain(trackId: string): GainNode {
    const context = this.context!;
    let gain = this.trackGains.get(trackId);
    if (!gain) {
      gain = context.createGain();
      gain.connect(this.master!);
      this.trackGains.set(trackId, gain);
    }
    return gain;
  }

  private applyMix(mix: Record<string, number>): void {
    const context = this.context;
    if (!context) return;
    for (const [trackId, volume] of Object.entries(mix)) {
      const gain = this.trackGain(trackId);
      const value = Math.min(1, Math.max(0, volume));
      gain.gain.setTargetAtTime(value, context.currentTime, 0.02);
    }
  }

  private stopTimer(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private stopVoices(): void {
    for (const voice of this.voices) {
      try {
        voice.osc.stop();
      } catch {
        // already stopped
      }
      voice.osc.disconnect();
      voice.gain.disconnect();
    }
    this.voices.clear();
    for (const source of this.externalSources) {
      try {
        source.stop();
      } catch {
        // already stopped
      }
      source.onended = null;
      source.disconnect();
    }
    this.externalSources.clear();
  }
}
