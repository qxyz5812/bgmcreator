import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  encodeSfxWav,
  parseAndValidateSfxRecipe,
  playSfxPreview,
  renderSfxRecipe,
  stopSfxPreview,
  validateSfxRecipe,
  type SfxRecipe,
} from "./sfx";

const contractRecipe = {
  recipe_version: "1.1",
  seed: 42,
  layers: [
    {
      kind: "tone",
      waveform: "sine",
      start_ms: 0,
      duration_ms: 100,
      frequency_start_hz: 660,
      frequency_end_hz: 880,
      gain: 0.18,
      attack_ms: 3,
      release_ms: 35,
    },
    {
      kind: "tone",
      waveform: "triangle",
      start_ms: 70,
      duration_ms: 140,
      frequency_start_hz: 880,
      frequency_end_hz: 1320,
      gain: 0.14,
      attack_ms: 2,
      release_ms: 70,
      lowpass_hz: 4000,
    },
    {
      kind: "noise",
      start_ms: 0,
      duration_ms: 24,
      gain: 0.06,
      attack_ms: 0,
      release_ms: 18,
    },
  ],
};

function baseTone(overrides: Partial<SfxRecipe["layers"][number]> = {}): SfxRecipe {
  return {
    recipe_version: "1.1",
    seed: 42,
    layers: [
      {
        kind: "tone",
        waveform: "sine",
        start_ms: 0,
        duration_ms: 20,
        frequency_start_hz: 440,
        frequency_end_hz: 880,
        gain: 0.2,
        attack_ms: 3,
        release_ms: 4,
        ...overrides,
      } as SfxRecipe["layers"][number],
    ],
  };
}

function asJson(value: unknown): string {
  return JSON.stringify(value);
}

function issueCodes(result: ReturnType<typeof parseAndValidateSfxRecipe>): string[] {
  return result.ok ? [] : result.issues.map((issue) => issue.code);
}

function issuePaths(result: ReturnType<typeof parseAndValidateSfxRecipe>): string[] {
  return result.ok ? [] : result.issues.map((issue) => issue.path);
}

describe("parseAndValidateSfxRecipe", () => {
  it("accepts the contract example and preserves its semantic values", () => {
    const result = parseAndValidateSfxRecipe(asJson(contractRecipe));
    expect(result).toEqual({ ok: true, recipe: contractRecipe });
  });

  it("accepts one and four layer recipes at the layer-count boundaries", () => {
    const oneLayer = { ...contractRecipe, layers: [contractRecipe.layers[0]] };
    const fourLayers = {
      ...contractRecipe,
      layers: [
        ...contractRecipe.layers,
        { kind: "noise", start_ms: 0, duration_ms: 20, gain: 0.01, attack_ms: 0, release_ms: 0 },
      ],
    };
    expect(parseAndValidateSfxRecipe(asJson(oneLayer)).ok).toBe(true);
    expect(parseAndValidateSfxRecipe(asJson(fourLayers)).ok).toBe(true);
  });

  it("allows surrounding JSON whitespace but rejects fences, prose, trailing data and non-objects", () => {
    expect(parseAndValidateSfxRecipe(` \n${asJson(contractRecipe)}\t `).ok).toBe(true);
    for (const text of [
      `\`\`\`json\n${asJson(contractRecipe)}\n\`\`\``,
      `Here is the recipe: ${asJson(contractRecipe)}`,
      `${asJson(contractRecipe)} trailing`,
      `${asJson(contractRecipe)} {}`,
      "[{}]",
      "null",
    ]) {
      const result = parseAndValidateSfxRecipe(text);
      expect(result.ok).toBe(false);
      expect(result.ok ? [] : result.issues[0]?.code).toBe(
        text === "[{}]" || text === "null" ? "E_SFX_SHAPE" : "E_SFX_PARSE",
      );
    }
  });

  it("rejects version errors, missing fields, unknown fields and malformed tone/noise unions", () => {
    const version = structuredClone(contractRecipe);
    version.recipe_version = "2.0";
    expect(issueCodes(parseAndValidateSfxRecipe(asJson(version)))).toContain("E_SFX_VERSION");

    const oldVersion = structuredClone(contractRecipe) as Record<string, unknown>;
    oldVersion.recipe_version = "1.0";
    expect(parseAndValidateSfxRecipe(asJson(oldVersion))).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([
        expect.objectContaining({ code: "E_SFX_VERSION", path: "/recipe_version" }),
      ]),
    });

    const missingVersion = structuredClone(contractRecipe) as Record<string, unknown>;
    delete missingVersion.recipe_version;
    expect(issueCodes(parseAndValidateSfxRecipe(asJson(missingVersion)))).toContain("E_SFX_VERSION");

    const wrongVersionShape = structuredClone(contractRecipe) as Record<string, unknown>;
    wrongVersionShape.recipe_version = 1.1;
    expect(issueCodes(parseAndValidateSfxRecipe(asJson(wrongVersionShape)))).toContain(
      "E_SFX_VERSION",
    );

    const missing = structuredClone(contractRecipe) as Record<string, unknown>;
    delete missing.seed;
    expect(parseAndValidateSfxRecipe(asJson(missing))).toMatchObject({
      ok: false,
      issues: expect.arrayContaining([expect.objectContaining({ code: "E_SFX_SHAPE", path: "/seed" })]),
    });

    const extra = structuredClone(contractRecipe) as typeof contractRecipe & { extra: boolean };
    extra.extra = true;
    const extraResult = parseAndValidateSfxRecipe(asJson(extra));
    expect(extraResult.ok).toBe(false);
    expect(issuePaths(extraResult)).toContain("/extra");

    const toneWithNoiseFields = structuredClone(contractRecipe);
    Object.assign(toneWithNoiseFields.layers[0], { extra_noise: 1 });
    expect(issuePaths(parseAndValidateSfxRecipe(asJson(toneWithNoiseFields)))).toContain(
      "/layers/0/extra_noise",
    );

    const noiseWithToneFields = {
      ...contractRecipe,
      layers: [{ ...contractRecipe.layers[2], waveform: "sine" }],
    };
    expect(issuePaths(parseAndValidateSfxRecipe(asJson(noiseWithToneFields)))).toContain(
      "/layers/0/waveform",
    );

    const badKind = structuredClone(contractRecipe);
    Object.assign(badKind.layers[0], { kind: "sample" });
    expect(issueCodes(parseAndValidateSfxRecipe(asJson(badKind)))).toContain("E_SFX_SHAPE");
  });

  it("rejects enum, type, integer, finite-number and field-range errors with JSON pointers", () => {
    const wrongType = structuredClone(contractRecipe);
    Object.assign(wrongType.layers[0], { gain: "loud" });
    expect(issuePaths(parseAndValidateSfxRecipe(asJson(wrongType)))).toContain("/layers/0/gain");

    const badWave = structuredClone(contractRecipe);
    Object.assign(badWave.layers[0], { waveform: "pulse" });
    expect(issueCodes(parseAndValidateSfxRecipe(asJson(badWave)))).toContain("E_SFX_SHAPE");

    const nonInteger = structuredClone(contractRecipe);
    nonInteger.seed = 1.5;
    expect(issueCodes(parseAndValidateSfxRecipe(asJson(nonInteger)))).toContain("E_SFX_RANGE");

    const invalidNumbers = [
      { ...contractRecipe, seed: -1 },
      { ...contractRecipe, seed: 4294967296 },
      { ...contractRecipe, layers: [{ ...contractRecipe.layers[0], gain: 0 }] },
      { ...contractRecipe, layers: [{ ...contractRecipe.layers[0], frequency_start_hz: 19 }] },
      { ...contractRecipe, layers: [{ ...contractRecipe.layers[0], frequency_end_hz: 16001 }] },
      { ...contractRecipe, layers: [{ ...contractRecipe.layers[0], start_ms: 0.5 }] },
      { ...contractRecipe, layers: [{ ...contractRecipe.layers[0], duration_ms: 2001 }] },
    ];
    for (const value of invalidNumbers) {
      expect(issueCodes(parseAndValidateSfxRecipe(asJson(value)))).toContain("E_SFX_RANGE");
    }

    for (const value of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const nonFinite = structuredClone(contractRecipe);
      Object.assign(nonFinite.layers[0], { gain: value });
      expect(issueCodes(validateSfxRecipe(nonFinite))).toContain("E_SFX_RANGE");
    }
    expect(
      issueCodes(parseAndValidateSfxRecipe(asJson(contractRecipe).replace('"gain":0.18', '"gain":1e400'))),
    ).toContain("E_SFX_RANGE");
  });

  it("validates optional lowpass_hz for tone and noise layers without clamping", () => {
    const withToneLowpass = structuredClone(contractRecipe);
    withToneLowpass.layers[0]!.lowpass_hz = 20;
    expect(parseAndValidateSfxRecipe(asJson(withToneLowpass)).ok).toBe(true);

    const withNoiseLowpass = {
      ...contractRecipe,
      layers: [{ ...contractRecipe.layers[2], lowpass_hz: 16000 }],
    };
    expect(parseAndValidateSfxRecipe(asJson(withNoiseLowpass))).toEqual({
      ok: true,
      recipe: withNoiseLowpass,
    });

    const withoutLowpass = structuredClone(contractRecipe);
    delete (withoutLowpass.layers[1] as { lowpass_hz?: number }).lowpass_hz;
    const accepted = parseAndValidateSfxRecipe(asJson(withoutLowpass));
    expect(accepted.ok).toBe(true);
    if (accepted.ok) {
      expect(Object.hasOwn(accepted.recipe.layers[1]!, "lowpass_hz")).toBe(false);
    }

    for (const invalidType of ["4000", null, {}, [4000], true]) {
      const bad = structuredClone(contractRecipe) as unknown as {
        layers: Array<Record<string, unknown>>;
      };
      bad.layers[0]!.lowpass_hz = invalidType;
      const result = parseAndValidateSfxRecipe(asJson(bad));
      expect(result.ok).toBe(false);
      expect(issueCodes(result)).toContain("E_SFX_SHAPE");
      expect(issuePaths(result)).toContain("/layers/0/lowpass_hz");
    }

    for (const invalidRange of [19, 16001, Number.NaN, Number.POSITIVE_INFINITY]) {
      const bad = structuredClone(contractRecipe) as unknown as {
        layers: Array<Record<string, unknown>>;
      };
      bad.layers[0]!.lowpass_hz = invalidRange;
      const result = validateSfxRecipe(bad);
      expect(result.ok).toBe(false);
      expect(issueCodes(result)).toContain("E_SFX_RANGE");
      expect(issuePaths(result)).toContain("/layers/0/lowpass_hz");
    }

    const otherFilter = structuredClone(contractRecipe) as unknown as {
      layers: Array<Record<string, unknown>>;
    };
    otherFilter.layers[0]!.highpass_hz = 100;
    const unknown = parseAndValidateSfxRecipe(asJson(otherFilter));
    expect(unknown.ok).toBe(false);
    expect(issueCodes(unknown)).toContain("E_SFX_SHAPE");
    expect(issuePaths(unknown)).toContain("/layers/0/highpass_hz");
  });

  it("rejects layer-count, start, duration, end and envelope invariants", () => {
    expect(issueCodes(parseAndValidateSfxRecipe(asJson({ ...contractRecipe, layers: [] })))).toContain(
      "E_SFX_INVARIANT",
    );
    const fiveLayers = { ...contractRecipe, layers: Array(5).fill(contractRecipe.layers[0]) };
    expect(issuePaths(parseAndValidateSfxRecipe(asJson(fiveLayers)))).toContain("/layers");

    const noZeroStart = { ...contractRecipe, layers: [{ ...contractRecipe.layers[0], start_ms: 1 }] };
    expect(issueCodes(parseAndValidateSfxRecipe(asJson(noZeroStart)))).toContain("E_SFX_INVARIANT");
    expect(issuePaths(parseAndValidateSfxRecipe(asJson(noZeroStart)))).toContain("/layers");

    const tooShort = { ...contractRecipe, layers: [{ ...contractRecipe.layers[0], duration_ms: 19 }] };
    expect(issueCodes(parseAndValidateSfxRecipe(asJson(tooShort)))).toContain("E_SFX_INVARIANT");

    const endTooLate = {
      ...contractRecipe,
      layers: [{ ...contractRecipe.layers[0], start_ms: 1999, duration_ms: 2 }],
    };
    expect(issuePaths(parseAndValidateSfxRecipe(asJson(endTooLate)))).toContain("/layers/0");

    const envelopeTooLong = {
      ...contractRecipe,
      layers: [{ ...contractRecipe.layers[0], duration_ms: 100, attack_ms: 60, release_ms: 41 }],
    };
    expect(issueCodes(parseAndValidateSfxRecipe(asJson(envelopeTooLong)))).toContain("E_SFX_INVARIANT");
  });

  it("sorts validation issues by JSON Pointer path", () => {
    const invalid = {
      ...contractRecipe,
      extra: true,
      layers: [{ ...contractRecipe.layers[0], gain: 0, waveform: "other", unknown: true }],
    };
    const result = parseAndValidateSfxRecipe(asJson(invalid));
    expect(issuePaths(result)).toEqual([...issuePaths(result)].sort());
  });
});

type ParamEvent = { method: "set" | "ramp"; value: number; time: number };

class FakeAudioParam {
  value = 0;
  readonly events: ParamEvent[] = [];
  setValueAtTime(value: number, time: number): void {
    this.events.push({ method: "set", value, time });
  }
  linearRampToValueAtTime(value: number, time: number): void {
    this.events.push({ method: "ramp", value, time });
  }
}

class FakeGainNode {
  readonly gain = new FakeAudioParam();
  readonly connectedTo: unknown[] = [];
  connect(destination: unknown): void {
    this.connectedTo.push(destination);
  }
}

class FakeBiquadFilterNode {
  type = "";
  readonly frequency = new FakeAudioParam();
  readonly Q = new FakeAudioParam();
  readonly connectedTo: unknown[] = [];
  connect(destination: unknown): void {
    this.connectedTo.push(destination);
  }
}

class FakeOscillatorNode {
  type = "sine";
  readonly frequency = new FakeAudioParam();
  startedAt: number | undefined;
  stoppedAt: number | undefined;
  readonly connectedTo: unknown[] = [];
  connect(destination: unknown): void {
    this.connectedTo.push(destination);
  }
  start(time: number): void {
    this.startedAt = time;
  }
  stop(time: number): void {
    this.stoppedAt = time;
  }
}

class FakeBufferSourceNode {
  buffer: FakeAudioBuffer | null = null;
  startedAt: number | undefined;
  stoppedAt: number | undefined;
  readonly connectedTo: unknown[] = [];
  connect(destination: unknown): void {
    this.connectedTo.push(destination);
  }
  start(time: number): void {
    this.startedAt = time;
  }
  stop(time: number): void {
    this.stoppedAt = time;
  }
}

class FakeAudioBuffer {
  private readonly data: Float32Array[];
  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(channel: number): Float32Array {
    return this.data[channel]!;
  }
}

class FakeOfflineAudioContext {
  static instances: FakeOfflineAudioContext[] = [];
  static constructorFails = false;
  static renderingFails = false;
  readonly gains: FakeGainNode[] = [];
  readonly filters: FakeBiquadFilterNode[] = [];
  readonly oscillators: FakeOscillatorNode[] = [];
  readonly sources: FakeBufferSourceNode[] = [];
  readonly buffers: FakeAudioBuffer[] = [];
  readonly destination = {};

  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number,
  ) {
    if (FakeOfflineAudioContext.constructorFails) throw new Error("constructor failed");
    FakeOfflineAudioContext.instances.push(this);
  }
  createGain(): FakeGainNode {
    const node = new FakeGainNode();
    this.gains.push(node);
    return node;
  }
  createBiquadFilter(): FakeBiquadFilterNode {
    const node = new FakeBiquadFilterNode();
    this.filters.push(node);
    return node;
  }
  createOscillator(): FakeOscillatorNode {
    const node = new FakeOscillatorNode();
    this.oscillators.push(node);
    return node;
  }
  createBufferSource(): FakeBufferSourceNode {
    const node = new FakeBufferSourceNode();
    this.sources.push(node);
    return node;
  }
  createBuffer(channels: number, length: number, sampleRate: number): FakeAudioBuffer {
    const buffer = new FakeAudioBuffer(channels, length, sampleRate);
    this.buffers.push(buffer);
    return buffer;
  }
  async startRendering(): Promise<AudioBuffer> {
    if (FakeOfflineAudioContext.renderingFails) throw new Error("render failed");
    return new FakeAudioBuffer(this.numberOfChannels, this.length, this.sampleRate) as unknown as AudioBuffer;
  }
}

beforeEach(() => {
  FakeOfflineAudioContext.instances = [];
  FakeOfflineAudioContext.constructorFails = false;
  FakeOfflineAudioContext.renderingFails = false;
  vi.stubGlobal("OfflineAudioContext", FakeOfflineAudioContext);
});

afterEach(() => vi.unstubAllGlobals());

describe("renderSfxRecipe", () => {
  it("rejects an invalid recipe before creating an OfflineAudioContext", async () => {
    await expect(renderSfxRecipe(baseTone({ gain: 0.5 }))).rejects.toMatchObject({
      code: "E_SFX_RANGE",
    });
    expect(FakeOfflineAudioContext.instances).toHaveLength(0);
  });

  it("uses half-up frame rounding and schedules tone sweep and attack/hold/release", async () => {
    const recipe = baseTone({ start_ms: 5, duration_ms: 15, attack_ms: 2, release_ms: 4 });
    recipe.layers.push({
      kind: "noise",
      start_ms: 0,
      duration_ms: 20,
      gain: 0.01,
      attack_ms: 0,
      release_ms: 0,
    });
    const render = await renderSfxRecipe(recipe);
    const context = FakeOfflineAudioContext.instances[0]!;
    const oscillator = context.oscillators[0]!;
    const envelope = context.gains[1]!.gain;

    expect([context.numberOfChannels, context.sampleRate, context.length]).toEqual([2, 44100, 882]);
    expect(render).toMatchObject({ sample_rate: 44100, channels: 2, frames: 882, duration_ms: 20 });
    expect(oscillator.type).toBe("sine");
    expect(oscillator.startedAt).toBe(221 / 44100);
    expect(oscillator.stoppedAt).toBe(882 / 44100);
    expect(oscillator.frequency.events).toEqual([
      { method: "set", value: 440, time: 221 / 44100 },
      { method: "ramp", value: 880, time: 882 / 44100 },
    ]);
    expect(envelope.events).toEqual([
      { method: "set", value: 0, time: 221 / 44100 },
      { method: "ramp", value: 0.2, time: 309 / 44100 },
      { method: "set", value: 0.2, time: 706 / 44100 },
      { method: "ramp", value: 0, time: 882 / 44100 },
    ]);
    expect(context.gains[0]!.gain.value).toBe(1);
    expect(context.filters).toHaveLength(0);
    expect(oscillator.connectedTo).toEqual([context.gains[1]]);
    expect(context.gains[1]!.connectedTo).toEqual([context.gains[0]]);
  });

  it("inserts a fixed-Q lowpass filter between a tone source and its gain envelope", async () => {
    await renderSfxRecipe(baseTone({ lowpass_hz: 1200 }));
    const context = FakeOfflineAudioContext.instances[0]!;
    const filter = context.filters[0]!;
    const oscillator = context.oscillators[0]!;
    const layerGain = context.gains[1]!;

    expect(context.filters).toHaveLength(1);
    expect(filter.type).toBe("lowpass");
    expect(filter.frequency.value).toBe(1200);
    expect(filter.Q.value).toBe(0.7071067811865476);
    expect(oscillator.connectedTo).toEqual([filter]);
    expect(filter.connectedTo).toEqual([layerGain]);
    expect(layerGain.connectedTo).toEqual([context.gains[0]]);
    // The tone sweep stays on the oscillator before filtering.
    expect(oscillator.frequency.events).toEqual([
      { method: "set", value: 440, time: 0 },
      { method: "ramp", value: 880, time: 882 / 44100 },
    ]);
    // The gain envelope is unchanged and applied after the filter.
    expect(layerGain.gain.events).toEqual([
      { method: "set", value: 0, time: 0 },
      { method: "ramp", value: 0.2, time: 132 / 44100 },
      { method: "set", value: 0.2, time: 706 / 44100 },
      { method: "ramp", value: 0, time: 882 / 44100 },
    ]);
  });

  it("filters a noise source when lowpass_hz is set and leaves unfiltered layers direct", async () => {
    const recipe: SfxRecipe = {
      recipe_version: "1.1",
      seed: 42,
      layers: [
        {
          kind: "tone",
          waveform: "sine",
          start_ms: 0,
          duration_ms: 20,
          frequency_start_hz: 440,
          frequency_end_hz: 440,
          gain: 0.1,
          attack_ms: 0,
          release_ms: 0,
        },
        {
          kind: "noise",
          start_ms: 0,
          duration_ms: 20,
          gain: 0.1,
          attack_ms: 0,
          release_ms: 0,
          lowpass_hz: 6000,
        },
      ],
    };
    await renderSfxRecipe(recipe);
    const context = FakeOfflineAudioContext.instances[0]!;
    expect(context.filters).toHaveLength(1);
    const filter = context.filters[0]!;
    expect(filter.type).toBe("lowpass");
    expect(filter.frequency.value).toBe(6000);
    expect(filter.Q.value).toBe(0.7071067811865476);
    expect(context.oscillators[0]!.connectedTo).toEqual([context.gains[1]]);
    expect(context.sources[0]!.connectedTo).toEqual([filter]);
    expect(filter.connectedTo).toEqual([context.gains[2]]);
  });

  it("caps the 2000 ms render at 88200 frames", async () => {
    const render = await renderSfxRecipe(baseTone({ duration_ms: 2000 }));
    const context = FakeOfflineAudioContext.instances[0]!;
    expect(context.length).toBe(88200);
    expect(render.frames).toBe(88200);
  });

  it("renders seeded noise deterministically and changes the sequence with the seed", async () => {
    const noiseRecipe: SfxRecipe = {
      recipe_version: "1.1",
      seed: 42,
      layers: [{ kind: "noise", start_ms: 0, duration_ms: 20, gain: 0.2, attack_ms: 0, release_ms: 0 }],
    };
    await renderSfxRecipe(noiseRecipe);
    const first = FakeOfflineAudioContext.instances[0]!.buffers[0]!.getChannelData(0).slice();
    await renderSfxRecipe(noiseRecipe);
    const second = FakeOfflineAudioContext.instances[1]!.buffers[0]!.getChannelData(0).slice();
    await renderSfxRecipe({ ...noiseRecipe, seed: 43 });
    const different = FakeOfflineAudioContext.instances[2]!.buffers[0]!.getChannelData(0);

    expect(Array.from(first)).toEqual(Array.from(second));
    expect(Array.from(first)).not.toEqual(Array.from(different));
    expect(FakeOfflineAudioContext.instances[0]!.sources[0]!.startedAt).toBe(0);
    expect(FakeOfflineAudioContext.instances[0]!.sources[0]!.stoppedAt).toBe(882 / 44100);
    expect(FakeOfflineAudioContext.instances[0]!.gains[1]!.gain.events).toEqual([
      { method: "set", value: 0, time: 0 },
      { method: "set", value: 0.2, time: 0 },
      { method: "set", value: 0.2, time: 882 / 44100 },
      { method: "set", value: 0, time: 882 / 44100 },
    ]);
  });

  it("schedules a zero-hold envelope when attack and release meet", async () => {
    await renderSfxRecipe(baseTone({ attack_ms: 10, release_ms: 10 }));
    expect(FakeOfflineAudioContext.instances[0]!.gains[1]!.gain.events).toEqual([
      { method: "set", value: 0, time: 0 },
      { method: "ramp", value: 0.2, time: 441 / 44100 },
      { method: "ramp", value: 0, time: 882 / 44100 },
    ]);
  });

  it("matches the xorshift32 sample fixture for layer mixing and zero-state fallback", async () => {
    const seed = 0x3c6ef372;
    expect((seed ^ Math.imul(2, 0x9e3779b9)) >>> 0).toBe(0);
    const recipe: SfxRecipe = {
      recipe_version: "1.1",
      seed,
      layers: [
        { kind: "noise", start_ms: 0, duration_ms: 20, gain: 0.1, attack_ms: 0, release_ms: 0 },
        { kind: "noise", start_ms: 0, duration_ms: 20, gain: 0.1, attack_ms: 0, release_ms: 0 },
      ],
    };
    await renderSfxRecipe(recipe);
    const [layerZero, layerOne] = FakeOfflineAudioContext.instances[0]!.buffers;

    expect(Array.from(layerZero!.getChannelData(0).slice(0, 3))).toEqual([
      0.8990719318389893,
      -0.7469940781593323,
      0.23667098581790924,
    ]);
    // Layer one starts at x=0 for this seed, so its first sample verifies the mandated fallback to x=1.
    expect(Array.from(layerOne!.getChannelData(0).slice(0, 3))).toEqual([
      -0.9998741149902344,
      -0.9685051441192627,
      0.2328082025051117,
    ]);
  });

  it("reports unavailable and failed OfflineAudioContext rendering without returning a partial render", async () => {
    vi.stubGlobal("OfflineAudioContext", undefined);
    await expect(renderSfxRecipe(baseTone())).rejects.toMatchObject({ code: "E_SFX_RENDER_UNAVAILABLE" });

    vi.stubGlobal("OfflineAudioContext", FakeOfflineAudioContext);
    FakeOfflineAudioContext.constructorFails = true;
    await expect(renderSfxRecipe(baseTone())).rejects.toMatchObject({ code: "E_SFX_RENDER_FAILED" });

    FakeOfflineAudioContext.constructorFails = false;
    FakeOfflineAudioContext.renderingFails = true;
    await expect(renderSfxRecipe(baseTone())).rejects.toMatchObject({ code: "E_SFX_RENDER_FAILED" });
  });
});

class FakeRealtimeBufferSource {
  buffer: AudioBuffer | null = null;
  loop = true;
  onended: (() => void) | null = null;
  starts = 0;
  stops = 0;
  connect(): void {}
  start(): void {
    this.starts += 1;
  }
  stop(): void {
    this.stops += 1;
  }
}

class FakeRealtimeAudioContext {
  static instances: FakeRealtimeAudioContext[] = [];
  static resumeFails = false;
  static resumeGate: (() => Promise<void>) | null = null;
  state: AudioContextState = "suspended";
  readonly destination = {} as AudioDestinationNode;
  readonly sources: FakeRealtimeBufferSource[] = [];

  constructor() {
    FakeRealtimeAudioContext.instances.push(this);
  }
  async resume(): Promise<void> {
    if (FakeRealtimeAudioContext.resumeFails) throw new Error("resume failed");
    await FakeRealtimeAudioContext.resumeGate?.();
    this.state = "running";
  }
  createBufferSource(): AudioBufferSourceNode {
    const source = new FakeRealtimeBufferSource();
    this.sources.push(source);
    return source as unknown as AudioBufferSourceNode;
  }
}

describe("playSfxPreview and stopSfxPreview", () => {
  it("maps unavailable audio to a stable error, replays once after stopping, and stops on demand", async () => {
    const render = await renderSfxRecipe(baseTone());
    vi.stubGlobal("AudioContext", undefined);
    await expect(playSfxPreview(render)).rejects.toMatchObject({
      code: "E_SFX_PREVIEW_UNAVAILABLE",
    });

    FakeRealtimeAudioContext.instances = [];
    FakeRealtimeAudioContext.resumeFails = true;
    FakeRealtimeAudioContext.resumeGate = null;
    vi.stubGlobal("AudioContext", FakeRealtimeAudioContext);
    await expect(playSfxPreview(render)).rejects.toMatchObject({
      code: "E_SFX_PREVIEW_UNAVAILABLE",
    });
    FakeRealtimeAudioContext.resumeFails = false;
    let releaseResume!: () => void;
    FakeRealtimeAudioContext.resumeGate = () =>
      new Promise<void>((resolve) => {
        releaseResume = resolve;
      });
    const pending = playSfxPreview(render);
    stopSfxPreview();
    releaseResume();
    await expect(pending).resolves.toBe(false);
    expect(FakeRealtimeAudioContext.instances[0]!.sources).toHaveLength(0);

    FakeRealtimeAudioContext.instances[0]!.state = "suspended";
    let rejectResume!: (reason?: unknown) => void;
    FakeRealtimeAudioContext.resumeGate = () =>
      new Promise<void>((_resolve, reject) => {
        rejectResume = reject;
      });
    const canceledBeforeResumeFailed = playSfxPreview(render);
    stopSfxPreview();
    rejectResume(new Error("resume failed after cancellation"));
    await expect(canceledBeforeResumeFailed).resolves.toBe(false);
    expect(FakeRealtimeAudioContext.instances[0]!.sources).toHaveLength(0);
    FakeRealtimeAudioContext.resumeGate = null;

    await expect(playSfxPreview(render)).resolves.toBe(true);
    const context = FakeRealtimeAudioContext.instances[0]!;
    const first = context.sources[0]!;
    expect(first.buffer).toBe(render.buffer);
    expect(first.loop).toBe(false);
    expect(first.starts).toBe(1);

    await expect(playSfxPreview(render)).resolves.toBe(true);
    const second = context.sources[1]!;
    expect(first.stops).toBe(1);
    expect(second.buffer).toBe(render.buffer);
    expect(second.starts).toBe(1);
    stopSfxPreview();
    stopSfxPreview();
    expect(second.stops).toBe(1);
  });
});

describe("encodeSfxWav", () => {
  it("encodes ordinary stereo PCM16 WAV bytes without loop or sidecar structures", () => {
    const buffer = new FakeAudioBuffer(2, 2, 44100);
    buffer.getChannelData(0).set([0.5, 1]);
    buffer.getChannelData(1).set([-0.5, -1]);
    const result = encodeSfxWav({
      buffer: buffer as unknown as AudioBuffer,
      sample_rate: 44100,
      channels: 2,
      frames: 2,
      duration_ms: 20,
    });
    const bytes = result.wav;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const ascii = (offset: number, length: number) =>
      String.fromCharCode(...bytes.subarray(offset, offset + length));

    expect(result.mime_type).toBe("audio/wav");
    expect(ascii(0, 4)).toBe("RIFF");
    expect(ascii(8, 4)).toBe("WAVE");
    expect(ascii(12, 4)).toBe("fmt ");
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getUint16(34, true)).toBe(16);
    expect(ascii(36, 4)).toBe("data");
    expect(view.getUint32(40, true)).toBe(8);
    expect([44, 46, 48, 50].map((offset) => view.getInt16(offset, true))).toEqual([
      16384, -16384, 32767, -32768,
    ]);
    expect(bytes.byteLength).toBe(52);
    expect(ascii(44, 4)).not.toBe("smpl");
    expect(bytes.byteLength).toBe(44 + 2 * 2 * 2);
  });

  it("maps encoder failures to E_SFX_EXPORT_FAILED", () => {
    const brokenBuffer = {
      numberOfChannels: 2,
      length: 1,
      sampleRate: 44100,
      getChannelData: () => {
        throw new Error("encoder source failed");
      },
    } as unknown as AudioBuffer;
    expect(() =>
      encodeSfxWav({
        buffer: brokenBuffer,
        sample_rate: 44100,
        channels: 2,
        frames: 1,
        duration_ms: 20,
      }),
    ).toThrow(expect.objectContaining({ code: "E_SFX_EXPORT_FAILED" }));
  });
});
