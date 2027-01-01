import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import type { SfxRender } from "./audio/sfx";
import { LanguageProvider, LANGUAGES, translate } from "./i18n";
import { SfxWaveform } from "./SfxWaveform";
import {
  SFX_WAVEFORM_COLUMN_COUNT,
  SFX_WAVEFORM_HEIGHT,
  SFX_WAVEFORM_WIDTH,
  deriveSfxWaveform,
} from "./sfxWaveformData";

function fakeRender(samples: number[], durationMs?: number): SfxRender {
  const frames = samples.length;
  const data = new Float32Array(samples);
  const buffer = {
    numberOfChannels: 2,
    length: frames,
    sampleRate: 44100,
    duration: frames / 44100,
    getChannelData: (channel: number) => {
      if (channel !== 0) throw new Error("dual-mono preview reads channel 0 only");
      return data;
    },
  };
  return {
    buffer: buffer as unknown as AudioBuffer,
    sample_rate: 44100,
    channels: 2,
    frames,
    duration_ms: durationMs ?? (frames / 44100) * 1000,
  };
}

describe("read-only waveform derivation", () => {
  it("reports unavailable when there is no usable render or buffer", () => {
    expect(deriveSfxWaveform(null)).toEqual({ available: false });
    expect(deriveSfxWaveform(undefined)).toEqual({ available: false });
    expect(
      deriveSfxWaveform({
        buffer: {} as AudioBuffer,
        sample_rate: 44100,
        channels: 2,
        frames: 10,
        duration_ms: 1,
      }),
    ).toEqual({ available: false });
    expect(
      deriveSfxWaveform({
        buffer: {
          numberOfChannels: 2,
          length: 0,
          getChannelData: () => new Float32Array(0),
        } as unknown as AudioBuffer,
        sample_rate: 44100,
        channels: 2,
        frames: 0,
        duration_ms: 0,
      }),
    ).toEqual({ available: false });
  });

  it("derives min/max columns from actual samples without normalizing amplitude", () => {
    const samples = [0.5, 0.5, -0.25, 0.125, 0.125, 0.125, -0.5, -0.5];
    const data = deriveSfxWaveform(fakeRender(samples), { columns: 2, width: 100, height: 40 });
    expect(data.available).toBe(true);
    if (!data.available) return;
    expect(data.frames).toBe(8);
    expect(data.durationMs).toBeCloseTo((8 / 44100) * 1000, 10);
    expect(data.columns).toEqual([
      { min: -0.25, max: 0.5 },
      { min: -0.5, max: 0.125 },
    ]);
    expect(data.width).toBe(100);
    expect(data.height).toBe(40);
    expect(data.baselineY).toBe(20);
    // Sample 0.5 maps to a quarter height from the top; the amplitude is not stretched to full scale.
    expect(data.path).toContain("10"); // (1 - 0.5) / 2 * 40 = 10
    expect(data.path).toContain("30"); // (1 - (-0.5)) / 2 * 40 = 30
    expect(data.path.endsWith(" Z")).toBe(true);
  });

  it("produces a non-empty waveform for the shortest 20 ms render", () => {
    const frames = 882;
    const samples = Array.from({ length: frames }, (_, index) =>
      Math.sin((index / 44100) * Math.PI * 2 * 440) * 0.5,
    );
    const data = deriveSfxWaveform(fakeRender(samples, 20));
    expect(data.available).toBe(true);
    if (!data.available) return;
    expect(data.frames).toBe(882);
    expect(data.durationMs).toBeCloseTo(20, 10);
    expect(data.columns.length).toBeGreaterThan(0);
    expect(data.columns.every((column) => Number.isFinite(column.min) && Number.isFinite(column.max))).toBe(true);
    expect(data.columns.some((column) => column.max > 0.4)).toBe(true);
    expect(data.columns.some((column) => column.min < -0.4)).toBe(true);
    expect(new Set(data.columns.map((column) => column.max)).size).toBeGreaterThan(1);
    expect(data.path.length).toBeGreaterThan(10);
    expect(data.width).toBe(SFX_WAVEFORM_WIDTH);
    expect(data.width).toBeGreaterThanOrEqual(960);
    expect(data.height).toBe(SFX_WAVEFORM_HEIGHT);
    expect(data.columns).toHaveLength(882);
  });

  it("defaults to at least 960 columns and gives every frame a column for short renders", () => {
    expect(SFX_WAVEFORM_COLUMN_COUNT).toBeGreaterThanOrEqual(960);
    expect(SFX_WAVEFORM_WIDTH).toBeGreaterThanOrEqual(960);

    const longRender = fakeRender(
      Array.from({ length: 4410 }, (_, index) => Math.sin(index / 5) * 0.25),
    );
    const longData = deriveSfxWaveform(longRender);
    expect(longData.available).toBe(true);
    if (!longData.available) return;
    expect(longData.columns).toHaveLength(SFX_WAVEFORM_COLUMN_COUNT);
    expect(longData.columns).toHaveLength(960);
    expect(longData.path.split(" L")).toHaveLength(960 * 2 + 2);

    // Amplitudes stay absolute; a 0.25 sample is not stretched to full height.
    const flatData = deriveSfxWaveform(fakeRender(Array.from({ length: 1000 }, () => 0.25)));
    expect(flatData.available).toBe(true);
    if (!flatData.available) return;
    expect(flatData.columns.every((column) => column.min === 0.25 && column.max === 0.25)).toBe(true);
    expect(flatData.path.startsWith("M0 24")).toBe(true); // (1 - 0.25) / 2 * 64 = 24

    const shortRender = fakeRender(Array.from({ length: 400 }, () => 0.5));
    const shortData = deriveSfxWaveform(shortRender);
    expect(shortData.available).toBe(true);
    if (!shortData.available) return;
    expect(shortData.columns).toHaveLength(400);
  });

  it("caps columns at the frame count and never modifies the buffer samples", () => {
    const original = [0.25, -0.5, 0.5, -0.25];
    const render = fakeRender(original);
    const data = deriveSfxWaveform(render, { columns: 240 });
    expect(data.available).toBe(true);
    if (!data.available) return;
    expect(data.columns).toEqual([
      { min: 0.25, max: 0.25 },
      { min: -0.5, max: -0.5 },
      { min: 0.5, max: 0.5 },
      { min: -0.25, max: -0.25 },
    ]);
    // The fake buffer returns the same array instance on every call, so this asserts
    // that derivation did not write to the render's sample data.
    const live = render.buffer.getChannelData(0);
    expect(Array.from(live)).toEqual(original);
    expect(deriveSfxWaveform(render, { columns: 240 })).toEqual(data);
    expect(Array.from(render.buffer.getChannelData(0))).toEqual(original);
  });
});

describe("SfxWaveform component", () => {
  it("renders an accessible, non-interactive image with duration and stale semantics", () => {
    const render = fakeRender(
      Array.from({ length: 882 }, (_, index) => (index % 2 === 0 ? 0.5 : -0.5)),
      20,
    );
    const current = renderToStaticMarkup(
      <LanguageProvider initialLanguage="en">
        <SfxWaveform render={render} stale={false} />
      </LanguageProvider>,
    );
    expect(current).toContain('role="img"');
    expect(current).not.toContain("<figcaption");
    expect(current).not.toContain("Read-only");
    expect(current).toContain("20 ms");
    expect(current).toContain("not editable");
    expect(current).toContain("sfx-waveform-baseline");
    expect(current).toContain("sfx-waveform-path");
    expect(current).not.toContain("tabindex");
    expect(current).not.toContain("Previous result");
    expect(current).not.toContain("sfx-waveform-stale");

    const stale = renderToStaticMarkup(
      <LanguageProvider initialLanguage="en">
        <SfxWaveform render={render} stale />
      </LanguageProvider>,
    );
    expect(stale).toContain("sfx-waveform-stale");
    expect(stale).toContain("Previous result");
    expect(stale).toContain("does not match the current inputs");
    expect(stale).toContain('role="img"');
  });

  it("shows a localized placeholder instead of a fake waveform when unavailable", () => {
    for (const language of LANGUAGES) {
      const html = renderToStaticMarkup(
        <LanguageProvider initialLanguage={language}>
          <SfxWaveform render={null} stale={false} />
        </LanguageProvider>,
      );
      expect(html).toContain(translate(language, "sfxWaveformEmpty"));
      expect(html).not.toContain("<figcaption");
      expect(html).not.toContain("Read-only");
      expect(html).not.toContain("只读波形");
      expect(html).not.toContain("唯讀波形");
      expect(html).not.toContain("読み取り専用の波形");
      expect(html).not.toContain("<svg");
      expect(html).not.toContain("sfx-waveform-path");
    }
  });
});
