import { describe, expect, it } from "vitest";

import { encodeWav, type WavSource } from "./wav";

function buffer(channels: number[][], sampleRate = 44100): WavSource {
  const data = channels.map((values) => Float32Array.from(values));
  return {
    numberOfChannels: data.length,
    sampleRate,
    length: data[0]?.length ?? 0,
    getChannelData: (channel: number) => data[channel],
  };
}

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(offset, offset + length));
}

describe("encodeWav", () => {
  it("writes a mono 16-bit PCM header", () => {
    const bytes = encodeWav(buffer([[0, 1, -1]], 22050));
    const header = view(bytes);

    expect(ascii(bytes, 0, 4)).toBe("RIFF");
    expect(header.getUint32(4, true)).toBe(bytes.length - 8);
    expect(ascii(bytes, 8, 4)).toBe("WAVE");
    expect(ascii(bytes, 12, 4)).toBe("fmt ");
    expect(header.getUint32(16, true)).toBe(16);
    expect(header.getUint16(20, true)).toBe(1); // PCM
    expect(header.getUint16(22, true)).toBe(1); // channels
    expect(header.getUint32(24, true)).toBe(22050);
    expect(header.getUint32(28, true)).toBe(44100); // byteRate
    expect(header.getUint16(32, true)).toBe(2); // blockAlign
    expect(header.getUint16(34, true)).toBe(16); // bits
    expect(ascii(bytes, 36, 4)).toBe("data");
    expect(header.getUint32(40, true)).toBe(6);
    expect(bytes.length).toBe(44 + 6);
  });

  it("interleaves stereo samples and clamps to int16", () => {
    const bytes = encodeWav(buffer([[0.5, 2], [-0.5, -2]]));
    const header = view(bytes);
    const samples = [44, 46, 48, 50].map((offset) => header.getInt16(offset, true));

    expect(header.getUint16(22, true)).toBe(2);
    expect(header.getUint32(28, true)).toBe(44100 * 4);
    expect(header.getUint16(32, true)).toBe(4);
    expect(header.getUint32(40, true)).toBe(8);
    expect(samples).toEqual([16384, -16384, 32767, -32768]);
    expect(bytes.length).toBe(44 + 8);
  });

  it("appends an smpl chunk with one forward loop", () => {
    const bytes = encodeWav(buffer([[0], [0]], 44100), { loopSamples: { start: 0, end: 99 } });
    const header = view(bytes);
    const dataBytes = header.getUint32(40, true);
    const smpl = 44 + dataBytes;
    const body = smpl + 8;

    expect(ascii(bytes, smpl, 4)).toBe("smpl");
    expect(header.getUint32(smpl + 4, true)).toBe(60);
    expect(header.getUint32(body, true)).toBe(0); // manufacturer
    expect(header.getUint32(body + 4, true)).toBe(0); // product
    expect(header.getUint32(body + 8, true)).toBe(22676); // 1e9 / 44100 ns
    expect(header.getUint32(body + 12, true)).toBe(60); // unity note
    expect(header.getUint32(body + 16, true)).toBe(0); // pitch fraction
    expect(header.getUint32(body + 20, true)).toBe(0); // smpte format
    expect(header.getUint32(body + 24, true)).toBe(0); // smpte offset
    expect(header.getUint32(body + 28, true)).toBe(1); // loop count
    expect(header.getUint32(body + 32, true)).toBe(0); // sampler data
    expect(header.getUint32(body + 36, true)).toBe(0); // cue id
    expect(header.getUint32(body + 40, true)).toBe(0); // forward loop
    expect(header.getUint32(body + 44, true)).toBe(0); // start sample
    expect(header.getUint32(body + 48, true)).toBe(99); // end sample, inclusive
    expect(header.getUint32(body + 52, true)).toBe(0); // fraction
    expect(header.getUint32(body + 56, true)).toBe(0); // play count
    expect(bytes.length).toBe(44 + dataBytes + 8 + 60);
    expect(header.getUint32(4, true)).toBe(bytes.length - 8);
  });

  it("omits the smpl chunk without a loop", () => {
    const bytes = encodeWav(buffer([[0.25]], 48000));
    expect(ascii(bytes, 0, 4)).toBe("RIFF");
    expect(bytes.length).toBe(44 + 2);
  });
});
