/**
 * RIFF/WAVE encoder for 16-bit PCM. Pure: it only needs an AudioBuffer-shaped
 * source, so it also runs in Node/Vitest with plain Float32Arrays.
 */

export type WavSource = {
  numberOfChannels: number;
  sampleRate: number;
  length: number;
  getChannelData(channel: number): Float32Array;
};

/** Sample range in `smpl` terms: start inclusive, end inclusive. */
export type WavLoopSamples = { start: number; end: number };

const BITS_PER_SAMPLE = 16;
const HEADER_BYTES = 44;
const FMT_BYTES = 16;
/** `smpl` body with a single forward loop: 9 uint32 header words + 6 per loop. */
const SMPL_BYTES = 60;

export function encodeWav(
  source: WavSource,
  options: { loopSamples?: WavLoopSamples } = {},
): Uint8Array<ArrayBuffer> {
  const channels = source.numberOfChannels;
  const bytesPerSample = BITS_PER_SAMPLE / 8;
  const blockAlign = channels * bytesPerSample;
  const byteRate = source.sampleRate * blockAlign;
  const dataBytes = source.length * blockAlign;
  const loop = options.loopSamples;
  const total = HEADER_BYTES + dataBytes + (loop ? 8 + SMPL_BYTES : 0);

  const bytes = new Uint8Array(total);
  const view = new DataView(bytes.buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, total - 8, true);
  writeAscii(view, 8, "WAVE");

  writeAscii(view, 12, "fmt ");
  view.setUint32(16, FMT_BYTES, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels, true);
  view.setUint32(24, source.sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, BITS_PER_SAMPLE, true);

  writeAscii(view, 36, "data");
  view.setUint32(40, dataBytes, true);

  const channelData = Array.from({ length: channels }, (_, channel) =>
    source.getChannelData(channel),
  );
  let offset = HEADER_BYTES;
  for (let frame = 0; frame < source.length; frame += 1) {
    for (let channel = 0; channel < channels; channel += 1) {
      view.setInt16(offset, toInt16(channelData[channel][frame]), true);
      offset += 2;
    }
  }

  if (loop) {
    writeAscii(view, offset, "smpl");
    view.setUint32(offset + 4, SMPL_BYTES, true);
    const body = offset + 8;
    view.setUint32(body, 0, true); // manufacturer
    view.setUint32(body + 4, 0, true); // product
    view.setUint32(body + 8, Math.round(1e9 / source.sampleRate), true); // sample period, ns
    view.setUint32(body + 12, 60, true); // MIDI unity note (C4)
    view.setUint32(body + 16, 0, true); // MIDI pitch fraction
    view.setUint32(body + 20, 0, true); // SMPTE format
    view.setUint32(body + 24, 0, true); // SMPTE offset
    view.setUint32(body + 28, 1, true); // one loop
    view.setUint32(body + 32, 0, true); // sampler data
    view.setUint32(body + 36, 0, true); // cue point id
    view.setUint32(body + 40, 0, true); // type 0 = forward
    view.setUint32(body + 44, loop.start, true);
    view.setUint32(body + 48, loop.end, true);
    view.setUint32(body + 52, 0, true); // fraction
    view.setUint32(body + 56, 0, true); // play count 0 = infinite
  }

  return bytes;
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let index = 0; index < text.length; index += 1) {
    view.setUint8(offset + index, text.charCodeAt(index));
  }
}

function toInt16(value: number): number {
  const clamped = Math.max(-1, Math.min(1, value));
  return Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff);
}
