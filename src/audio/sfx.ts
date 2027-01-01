import { encodeWav } from "./wav";

export type SfxLayerCommon = {
  start_ms: number;
  duration_ms: number;
  gain: number;
  attack_ms: number;
  release_ms: number;
  lowpass_hz?: number;
};

export type SfxWaveform = "sine" | "triangle" | "square" | "sawtooth";

export type SfxToneLayer = SfxLayerCommon & {
  kind: "tone";
  waveform: SfxWaveform;
  frequency_start_hz: number;
  frequency_end_hz: number;
};

export type SfxNoiseLayer = SfxLayerCommon & { kind: "noise" };
export type SfxLayer = SfxToneLayer | SfxNoiseLayer;
export type SfxRecipe = { recipe_version: "1.1"; seed: number; layers: SfxLayer[] };

export type SfxIssue = { code: string; path: string; message: string; hint?: string };
export type SfxRecipeResult =
  | { ok: true; recipe: SfxRecipe }
  | { ok: false; issues: SfxIssue[] };

export type SfxRender = {
  buffer: AudioBuffer;
  sample_rate: 44100;
  channels: 2;
  frames: number;
  duration_ms: number;
};
export type SfxWavExport = { wav: Uint8Array<ArrayBuffer>; mime_type: "audio/wav" };
export type SfxErrorCode =
  | "E_SFX_VERSION"
  | "E_SFX_SHAPE"
  | "E_SFX_RANGE"
  | "E_SFX_INVARIANT"
  | "E_SFX_RENDER_UNAVAILABLE"
  | "E_SFX_RENDER_FAILED"
  | "E_SFX_PREVIEW_UNAVAILABLE"
  | "E_SFX_EXPORT_FAILED";

const SAMPLE_RATE = 44100;
const MAX_DURATION_MS = 2000;
export const SFX_LOWPASS_Q = 0.7071067811865476;
const ROOT_FIELDS = ["recipe_version", "seed", "layers"];
const COMMON_FIELDS = [
  "kind",
  "start_ms",
  "duration_ms",
  "gain",
  "attack_ms",
  "release_ms",
  "lowpass_hz",
];
const TONE_FIELDS = ["waveform", "frequency_start_hz", "frequency_end_hz"];
const WAVEFORMS = ["sine", "triangle", "square", "sawtooth"];

type JsonRecord = Record<string, unknown>;
type NumberRule = { min: number; max: number; integer?: boolean };

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function pointer(path: string, key: string | number): string {
  const segment = String(key).replace(/~/g, "~0").replace(/\//g, "~1");
  return `${path}/${segment}`;
}

function sortIssues(issues: SfxIssue[]): SfxIssue[] {
  return issues.sort((left, right) => {
    if (left.path !== right.path) return left.path < right.path ? -1 : 1;
    if (left.code !== right.code) return left.code < right.code ? -1 : 1;
    return left.message < right.message ? -1 : left.message > right.message ? 1 : 0;
  });
}

function addUnknownFieldIssues(
  record: JsonRecord,
  allowed: string[],
  path: string,
  issues: SfxIssue[],
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      issues.push({
        code: "E_SFX_SHAPE",
        path: pointer(path, key),
        message: "Unknown field.",
      });
    }
  }
}

function readNumber(
  record: JsonRecord,
  key: string,
  path: string,
  rule: NumberRule,
  issues: SfxIssue[],
): number | undefined {
  const fieldPath = pointer(path, key);
  if (!Object.hasOwn(record, key)) {
    issues.push({ code: "E_SFX_SHAPE", path: fieldPath, message: "Required field is missing." });
    return undefined;
  }
  const value = record[key];
  if (typeof value !== "number") {
    issues.push({ code: "E_SFX_SHAPE", path: fieldPath, message: "Expected a number." });
    return undefined;
  }
  if (
    !Number.isFinite(value) ||
    (rule.integer && !Number.isInteger(value)) ||
    value < rule.min ||
    value > rule.max
  ) {
    const kind = rule.integer ? "integer" : "finite number";
    issues.push({
      code: "E_SFX_RANGE",
      path: fieldPath,
      message: `Expected a ${kind} in the range ${rule.min}..${rule.max}.`,
    });
    return undefined;
  }
  return value;
}

function readLayer(value: unknown, index: number, issues: SfxIssue[]): SfxLayer | undefined {
  const path = pointer("/layers", index);
  if (!isRecord(value)) {
    issues.push({ code: "E_SFX_SHAPE", path, message: "Expected a layer object." });
    return undefined;
  }

  const kind = value.kind;
  const fields = kind === "tone" ? [...COMMON_FIELDS, ...TONE_FIELDS] : COMMON_FIELDS;
  addUnknownFieldIssues(value, fields, path, issues);
  if (kind !== "tone" && kind !== "noise") {
    issues.push({
      code: "E_SFX_SHAPE",
      path: pointer(path, "kind"),
      message: 'Expected "tone" or "noise".',
    });
  }

  const start = readNumber(value, "start_ms", path, { min: 0, max: 1999, integer: true }, issues);
  const duration = readNumber(value, "duration_ms", path, { min: 1, max: 2000, integer: true }, issues);
  const gain = readNumber(value, "gain", path, { min: Number.MIN_VALUE, max: 0.25 }, issues);
  const attack = readNumber(value, "attack_ms", path, { min: 0, max: 2000, integer: true }, issues);
  const release = readNumber(value, "release_ms", path, { min: 0, max: 2000, integer: true }, issues);

  let lowpass: number | undefined;
  let lowpassValid = true;
  if (Object.hasOwn(value, "lowpass_hz")) {
    const fieldPath = pointer(path, "lowpass_hz");
    const raw = value.lowpass_hz;
    if (typeof raw !== "number") {
      issues.push({ code: "E_SFX_SHAPE", path: fieldPath, message: "Expected a number." });
      lowpassValid = false;
    } else if (!Number.isFinite(raw) || raw < 20 || raw > 16000) {
      issues.push({
        code: "E_SFX_RANGE",
        path: fieldPath,
        message: "Expected a finite number in the range 20..16000.",
      });
      lowpassValid = false;
    } else {
      lowpass = raw;
    }
  }

  let waveform: string | undefined;
  let frequencyStart: number | undefined;
  let frequencyEnd: number | undefined;
  if (kind === "tone") {
    if (!Object.hasOwn(value, "waveform")) {
      issues.push({
        code: "E_SFX_SHAPE",
        path: pointer(path, "waveform"),
        message: "Required field is missing.",
      });
    } else if (typeof value.waveform !== "string" || !WAVEFORMS.includes(value.waveform)) {
      issues.push({
        code: "E_SFX_SHAPE",
        path: pointer(path, "waveform"),
        message: "Unknown waveform.",
      });
    } else {
      waveform = value.waveform;
    }
    frequencyStart = readNumber(
      value,
      "frequency_start_hz",
      path,
      { min: 20, max: 16000 },
      issues,
    );
    frequencyEnd = readNumber(
      value,
      "frequency_end_hz",
      path,
      { min: 20, max: 16000 },
      issues,
    );
  }

  if (duration !== undefined && attack !== undefined && release !== undefined) {
    if (attack > duration || release > duration || attack + release > duration) {
      issues.push({
        code: "E_SFX_INVARIANT",
        path,
        message: "Attack and release must fit within the layer duration.",
      });
    }
  }
  if (start !== undefined && duration !== undefined && start + duration > MAX_DURATION_MS) {
    issues.push({
      code: "E_SFX_INVARIANT",
      path,
      message: "Layer end must not exceed 2000 ms.",
    });
  }

  if (!lowpassValid) return undefined;
  const lowpassField = lowpass !== undefined ? { lowpass_hz: lowpass } : {};
  if (
    kind === "tone" &&
    waveform !== undefined &&
    start !== undefined &&
    duration !== undefined &&
    gain !== undefined &&
    attack !== undefined &&
    release !== undefined &&
    frequencyStart !== undefined &&
    frequencyEnd !== undefined
  ) {
    return {
      kind,
      waveform: waveform as SfxWaveform,
      start_ms: start,
      duration_ms: duration,
      frequency_start_hz: frequencyStart,
      frequency_end_hz: frequencyEnd,
      gain,
      attack_ms: attack,
      release_ms: release,
      ...lowpassField,
    };
  }
  if (
    kind === "noise" &&
    start !== undefined &&
    duration !== undefined &&
    gain !== undefined &&
    attack !== undefined &&
    release !== undefined
  ) {
    return {
      kind,
      start_ms: start,
      duration_ms: duration,
      gain,
      attack_ms: attack,
      release_ms: release,
      ...lowpassField,
    };
  }
  return undefined;
}

export function parseAndValidateSfxRecipe(responseText: string): SfxRecipeResult {
  let value: unknown;
  try {
    value = JSON.parse(responseText) as unknown;
  } catch {
    return {
      ok: false,
      issues: [{ code: "E_SFX_PARSE", path: "", message: "Response must be one JSON object." }],
    };
  }
  return validateSfxRecipe(value);
}

export function validateSfxRecipe(value: unknown): SfxRecipeResult {
  if (!isRecord(value)) {
    return {
      ok: false,
      issues: [{ code: "E_SFX_SHAPE", path: "", message: "Expected a JSON object." }],
    };
  }

  const issues: SfxIssue[] = [];
  addUnknownFieldIssues(value, ROOT_FIELDS, "", issues);
  if (value.recipe_version !== "1.1") {
    issues.push({
      code: "E_SFX_VERSION",
      path: "/recipe_version",
      message: 'Expected recipe_version "1.1".',
    });
  }
  const seed = readNumber(value, "seed", "", { min: 0, max: 0xffffffff, integer: true }, issues);
  const layersValue = value.layers;
  let layers: SfxLayer[] = [];
  if (!Object.hasOwn(value, "layers")) {
    issues.push({ code: "E_SFX_SHAPE", path: "/layers", message: "Required field is missing." });
  } else if (!Array.isArray(layersValue)) {
    issues.push({ code: "E_SFX_SHAPE", path: "/layers", message: "Expected an array." });
  } else {
    if (layersValue.length < 1 || layersValue.length > 4) {
      issues.push({
        code: "E_SFX_INVARIANT",
        path: "/layers",
        message: "Recipe must contain 1 through 4 layers.",
      });
    }
    const parsedLayers = Array.from(layersValue, (layer, index) => readLayer(layer, index, issues));
    if (parsedLayers.every((layer): layer is SfxLayer => layer !== undefined)) layers = parsedLayers;

    const times = Array.from(layersValue, (layer) => {
      if (!isRecord(layer)) return undefined;
      const { start_ms: start, duration_ms: duration } = layer;
      if (
        typeof start !== "number" ||
        !Number.isInteger(start) ||
        start < 0 ||
        start > 1999 ||
        typeof duration !== "number" ||
        !Number.isInteger(duration) ||
        duration < 1 ||
        duration > 2000
      ) {
        return undefined;
      }
      return { start, end: start + duration };
    });
    if (!times.some((time) => time?.start === 0) && times.every((time) => time !== undefined)) {
      issues.push({
        code: "E_SFX_INVARIANT",
        path: "/layers",
        message: "At least one layer must start at 0 ms.",
      });
    }
    if (times.every(Boolean)) {
      const durationMs = Math.max(...times.map((time) => time!.end));
      if (durationMs < 20 || durationMs > MAX_DURATION_MS) {
        issues.push({
          code: "E_SFX_INVARIANT",
          path: "/layers",
          message: "Total recipe duration must be 20 through 2000 ms.",
        });
      }
    }
  }

  if (issues.length > 0) return { ok: false, issues: sortIssues(issues) };
  return { ok: true, recipe: { recipe_version: "1.1", seed: seed!, layers } };
}

function frameAt(milliseconds: number): number {
  return Math.floor((milliseconds * SAMPLE_RATE) / 1000 + 0.5);
}

function xorshift32Noise(seed: number, layerIndex: number, frames: number): Float32Array {
  let state = (seed ^ Math.imul(layerIndex + 1, 0x9e3779b9)) >>> 0;
  if (state === 0) state = 1;
  const samples = new Float32Array(frames);
  for (let frame = 0; frame < frames; frame += 1) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    samples[frame] = (state / 0xffffffff) * 2 - 1;
  }
  return samples;
}

export class SfxError extends Error {
  constructor(readonly code: SfxErrorCode, message: string) {
    super(message);
    this.name = "SfxError";
  }
}

export async function renderSfxRecipe(recipe: SfxRecipe): Promise<SfxRender> {
  const validation = validateSfxRecipe(recipe);
  if (!validation.ok) {
    const issue = validation.issues[0]!;
    throw new SfxError(issue.code as SfxErrorCode, issue.message);
  }
  const validatedRecipe = validation.recipe;
  if (typeof OfflineAudioContext === "undefined") {
    throw new SfxError("E_SFX_RENDER_UNAVAILABLE", "Offline audio rendering is unavailable.");
  }

  const durationMs = Math.max(
    ...validatedRecipe.layers.map((layer) => layer.start_ms + layer.duration_ms),
  );
  const frames = frameAt(durationMs);
  try {
    const context = new OfflineAudioContext(2, frames, SAMPLE_RATE);
    const master = context.createGain();
    master.gain.value = 1;
    master.connect(context.destination);

    validatedRecipe.layers.forEach((layer, index) => {
      const startFrame = frameAt(layer.start_ms);
      const endFrame = frameAt(layer.start_ms + layer.duration_ms);
      const startTime = startFrame / SAMPLE_RATE;
      const endTime = endFrame / SAMPLE_RATE;
      const gain = context.createGain();
      gain.gain.setValueAtTime(0, startTime);
      const attackEndFrame = frameAt(layer.start_ms + layer.attack_ms);
      const releaseStartFrame = frameAt(layer.start_ms + layer.duration_ms - layer.release_ms);
      const attackEndTime = attackEndFrame / SAMPLE_RATE;
      const releaseStartTime = releaseStartFrame / SAMPLE_RATE;
      if (attackEndFrame > startFrame) gain.gain.linearRampToValueAtTime(layer.gain, attackEndTime);
      else gain.gain.setValueAtTime(layer.gain, attackEndTime);
      if (releaseStartFrame > attackEndFrame) gain.gain.setValueAtTime(layer.gain, releaseStartTime);
      if (endFrame > releaseStartFrame) gain.gain.linearRampToValueAtTime(0, endTime);
      else gain.gain.setValueAtTime(0, endTime);
      gain.connect(master);

      let layerInput: AudioNode = gain;
      if (layer.lowpass_hz !== undefined) {
        const filter = context.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.value = layer.lowpass_hz;
        filter.Q.value = SFX_LOWPASS_Q;
        filter.connect(gain);
        layerInput = filter;
      }

      if (layer.kind === "tone") {
        const oscillator = context.createOscillator();
        oscillator.type = layer.waveform;
        oscillator.frequency.setValueAtTime(layer.frequency_start_hz, startTime);
        oscillator.frequency.linearRampToValueAtTime(layer.frequency_end_hz, endTime);
        oscillator.connect(layerInput);
        oscillator.start(startTime);
        oscillator.stop(endTime);
      } else {
        const noiseFrames = endFrame - startFrame;
        const noiseBuffer = context.createBuffer(1, noiseFrames, SAMPLE_RATE);
        noiseBuffer.getChannelData(0).set(xorshift32Noise(validatedRecipe.seed, index, noiseFrames));
        const source = context.createBufferSource();
        source.buffer = noiseBuffer;
        source.connect(layerInput);
        source.start(startTime);
        source.stop(endTime);
      }
    });

    const buffer = await context.startRendering();
    if (buffer.numberOfChannels !== 2 || buffer.sampleRate !== SAMPLE_RATE || buffer.length !== frames) {
      throw new Error("Offline renderer returned an unexpected buffer format.");
    }
    return { buffer, sample_rate: SAMPLE_RATE, channels: 2, frames, duration_ms: durationMs };
  } catch {
    throw new SfxError("E_SFX_RENDER_FAILED", "Offline audio rendering failed.");
  }
}

export function encodeSfxWav(render: SfxRender): SfxWavExport {
  try {
    return { wav: encodeWav(render.buffer), mime_type: "audio/wav" };
  } catch {
    throw new SfxError("E_SFX_EXPORT_FAILED", "WAV encoding failed.");
  }
}

let previewContext: AudioContext | null = null;
let previewSource: AudioBufferSourceNode | null = null;
let previewRequest = 0;

function stopCurrentPreview(): void {
  const source = previewSource;
  previewSource = null;
  if (!source) return;
  try {
    source.stop();
  } catch {
    // The source may have ended between the user's click and stop().
  }
}

export function stopSfxPreview(): void {
  previewRequest += 1;
  stopCurrentPreview();
}

export async function playSfxPreview(render: SfxRender): Promise<boolean> {
  const request = ++previewRequest;
  stopCurrentPreview();
  try {
    if (typeof AudioContext === "undefined") throw new Error("AudioContext is unavailable.");
    if (!previewContext || previewContext.state === "closed") previewContext = new AudioContext();
    if (previewContext.state !== "running") await previewContext.resume();
    if (request !== previewRequest) return false;

    const source = previewContext.createBufferSource();
    source.buffer = render.buffer;
    source.loop = false;
    source.connect(previewContext.destination);
    source.onended = () => {
      if (previewSource === source) previewSource = null;
    };
    previewSource = source;
    source.start();
    return true;
  } catch {
    if (request !== previewRequest) return false;
    stopCurrentPreview();
    throw new SfxError("E_SFX_PREVIEW_UNAVAILABLE", "Audio preview is unavailable.");
  }
}
