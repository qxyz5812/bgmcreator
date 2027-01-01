import type { SfxRender } from "./audio/sfx";

export const SFX_WAVEFORM_COLUMN_COUNT = 960;
export const SFX_WAVEFORM_WIDTH = 960;
export const SFX_WAVEFORM_HEIGHT = 64;

export type SfxWaveformColumn = { min: number; max: number };

export type SfxWaveformData =
  | { available: false }
  | {
      available: true;
      frames: number;
      durationMs: number;
      columns: SfxWaveformColumn[];
      width: number;
      height: number;
      baselineY: number;
      path: string;
    };

function readChannelSamples(render: SfxRender | null | undefined): Float32Array | null {
  try {
    const buffer = render?.buffer;
    if (!buffer || typeof buffer.getChannelData !== "function") return null;
    const frames = buffer.length;
    if (!Number.isInteger(frames) || frames <= 0) return null;
    if (typeof buffer.numberOfChannels === "number" && buffer.numberOfChannels < 1) return null;
    const samples = buffer.getChannelData(0);
    if (!samples || typeof samples.length !== "number" || samples.length < frames) return null;
    return samples;
  } catch {
    return null;
  }
}

function formatCoordinate(value: number): string {
  return String(Number(value.toFixed(3)));
}

/**
 * Derives a read-only min/max envelope from a successful render's AudioBuffer.
 * Uses actual samples over the full frame range and never normalizes amplitude.
 */
export function deriveSfxWaveform(
  render: SfxRender | null | undefined,
  options: { columns?: number; width?: number; height?: number } = {},
): SfxWaveformData {
  const samples = readChannelSamples(render);
  if (!samples) return { available: false };
  const frames = render!.buffer.length;
  const durationMs = (frames / 44100) * 1000;
  const width = options.width ?? SFX_WAVEFORM_WIDTH;
  const height = options.height ?? SFX_WAVEFORM_HEIGHT;
  const requestedColumns = Math.max(1, Math.floor(options.columns ?? SFX_WAVEFORM_COLUMN_COUNT));
  const columnCount = Math.max(1, Math.min(requestedColumns, frames));

  const columns: SfxWaveformColumn[] = [];
  for (let column = 0; column < columnCount; column += 1) {
    const start = Math.floor((column * frames) / columnCount);
    const end = Math.min(
      frames,
      Math.max(start + 1, Math.floor(((column + 1) * frames) / columnCount)),
    );
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (let index = start; index < end; index += 1) {
      const sample = samples[index]!;
      if (!Number.isFinite(sample)) continue;
      if (sample < min) min = sample;
      if (sample > max) max = sample;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      min = 0;
      max = 0;
    }
    columns.push({ min, max });
  }

  const baselineY = height / 2;
  const yFor = (value: number) => {
    const y = ((1 - value) / 2) * height;
    return Math.max(0, Math.min(height, y));
  };

  const first = columns[0]!;
  let path = `M0 ${formatCoordinate(yFor(first.max))}`;
  columns.forEach((column, index) => {
    const xRight = ((index + 1) * width) / columns.length;
    path += ` L${formatCoordinate(xRight)} ${formatCoordinate(yFor(column.max))}`;
  });
  path += ` L${formatCoordinate(width)} ${formatCoordinate(yFor(columns[columns.length - 1]!.min))}`;
  for (let index = columns.length - 1; index >= 0; index -= 1) {
    const column = columns[index]!;
    const xLeft = (index * width) / columns.length;
    path += ` L${formatCoordinate(xLeft)} ${formatCoordinate(yFor(column.min))}`;
  }
  path += " Z";

  return {
    available: true,
    frames,
    durationMs,
    columns,
    width,
    height,
    baselineY,
    path,
  };
}
