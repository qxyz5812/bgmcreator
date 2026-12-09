import { describe, expect, it } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import { parseProject, type ProjectView, type Track } from "../project";
import { exportMidi, midiFileName } from "./export";
import { encodeMidi } from "./midi";

const parsedDemo = parseProject(JSON.stringify(demo));
if (!parsedDemo.project) throw new Error("demo fixture must parse");
const demoProject: ProjectView = parsedDemo.project;

type ParsedEvent = {
  tick: number;
  delta: number[];
  status?: number;
  meta?: number;
  body: number[];
};

type ParsedTrack = { length: number; body: Uint8Array; events: ParsedEvent[] };

function readVlq(bytes: Uint8Array, start: number): { value: number; next: number; raw: number[] } {
  let value = 0;
  let pos = start;
  const raw: number[] = [];
  for (;;) {
    const byte = bytes[pos];
    if (byte === undefined) throw new Error("truncated VLQ");
    raw.push(byte);
    value = value * 128 + (byte & 0x7f);
    pos += 1;
    if ((byte & 0x80) === 0) return { value, next: pos, raw };
    if (raw.length === 4) throw new Error("VLQ longer than 4 bytes");
  }
}

function parseTrack(body: Uint8Array): ParsedEvent[] {
  const events: ParsedEvent[] = [];
  let pos = 0;
  let tick = 0;
  while (pos < body.length) {
    const delta = readVlq(body, pos);
    pos = delta.next;
    tick += delta.value;
    const status = body[pos];
    if (status === undefined) throw new Error("truncated event");
    if (status === 0xff) {
      const type = body[pos + 1];
      const length = readVlq(body, pos + 2);
      events.push({
        tick,
        delta: delta.raw,
        meta: type,
        body: Array.from(body.subarray(length.next, length.next + length.value)),
      });
      pos = length.next + length.value;
    } else if (status >= 0x80) {
      events.push({ tick, delta: delta.raw, status, body: [body[pos + 1], body[pos + 2]] });
      pos += 3;
    } else {
      throw new Error(`unexpected status byte ${status}; running status is not allowed`);
    }
  }
  return events;
}

function parseSmf(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (offset: number) => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (ascii(0) !== "MThd") throw new Error("missing MThd");
  const tracks: ParsedTrack[] = [];
  let pos = 8 + view.getUint32(4);
  while (pos < bytes.length) {
    if (ascii(pos) !== "MTrk") throw new Error(`unexpected chunk at ${pos}`);
    const length = view.getUint32(pos + 4);
    const body = bytes.subarray(pos + 8, pos + 8 + length);
    tracks.push({ length, body, events: parseTrack(body) });
    pos += 8 + length;
  }
  return {
    bytes,
    format: view.getUint16(8),
    ntrks: view.getUint16(10),
    division: view.getUint16(12),
    tracks,
  };
}

function text(event: ParsedEvent): string {
  return new TextDecoder().decode(Uint8Array.from(event.body));
}

function channelEvents(track: ParsedTrack): ParsedEvent[] {
  return track.events.filter((event) => event.status !== undefined);
}

function metaEvents(track: ParsedTrack, type: number): ParsedEvent[] {
  return track.events.filter((event) => event.meta === type);
}

function expectAscending(track: ParsedTrack): void {
  for (let index = 1; index < track.events.length; index += 1) {
    expect(track.events[index].tick).toBeGreaterThanOrEqual(track.events[index - 1].tick);
  }
}

/** Demo timing with a single track, so deltas come only from the notes. */
function singleTrack(notes: Track["notes"]): ProjectView {
  return {
    ...demoProject,
    loop: undefined,
    sections: [],
    tracks: [{ ...demoProject.tracks[0], notes }],
  };
}

describe("encodeMidi demo baseline", () => {
  const smf = parseSmf(encodeMidi(demoProject));

  it("writes the fixed 14-byte MThd", () => {
    expect(Array.from(smf.bytes.subarray(0, 14))).toEqual([
      0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, 0, 4, 0x01, 0xe0,
    ]);
    expect(smf.format).toBe(1);
    expect(smf.ntrks).toBe(1 + demoProject.tracks.length);
    expect(smf.division).toBe(480);
    expect(smf.bytes.length).toBe(316);
  });

  it("declares exact MTrk lengths that add up to the file size", () => {
    expect(smf.tracks.map((track) => track.length)).toEqual([92, 63, 56, 59]);
    expect(14 + smf.tracks.reduce((sum, track) => sum + 8 + track.length, 0)).toBe(
      smf.bytes.length,
    );
  });

  it("writes tempo and time signature once at tick 0 and no channel events", () => {
    const conductor = smf.tracks[0];
    expect(conductor.events.slice(0, 2).map((event) => event.meta)).toEqual([0x51, 0x58]);
    const tempos = metaEvents(conductor, 0x51);
    expect(tempos).toHaveLength(1);
    expect(tempos[0].tick).toBe(0);
    expect(tempos[0].body).toEqual([0x09, 0x89, 0x68]);
    const signatures = metaEvents(conductor, 0x58);
    expect(signatures).toHaveLength(1);
    expect(signatures[0].body).toEqual([4, 2, 24, 8]);
    expect(metaEvents(conductor, 0x03)).toHaveLength(0);
    expect(channelEvents(conductor)).toHaveLength(0);
  });

  it("writes exactly the four markers in tick order", () => {
    const markers = metaEvents(smf.tracks[0], 0x06);
    expect(markers.map((event) => [event.tick, text(event)])).toEqual([
      [0, "bgm-tools:loop_start"],
      [0, "主题 A"],
      [3840, "主题 A'"],
      [7680, "bgm-tools:loop_end"],
    ]);
  });

  it("writes 14 note-on and 14 note-off events", () => {
    const channels = smf.tracks.slice(1).flatMap(channelEvents);
    const ons = channels.filter((event) => event.status === 0x90);
    const offs = channels.filter((event) => event.status === 0x80);
    expect(ons).toHaveLength(14);
    expect(offs).toHaveLength(14);
    // Velocity 0 would mean note-off, so every non-zero velocity event is a note-on.
    expect(channels.filter((event) => event.body[1] !== 0).every((event) => event.status === 0x90)).toBe(true);
    expect(offs.every((event) => event.body[1] === 0)).toBe(true);
  });

  it("ends every track with an EOT at length_ticks and keeps ticks ascending", () => {
    smf.tracks.forEach((track) => {
      expectAscending(track);
      const last = track.events[track.events.length - 1];
      expect(last.meta).toBe(0x2f);
      expect(last.tick).toBe(demoProject.length_ticks);
    });
  });

  it("is deterministic", () => {
    expect(encodeMidi(demoProject)).toEqual(encodeMidi(demoProject));
  });
});

describe("encodeMidi track mapping", () => {
  it("maps each project track to its own MTrk with a name at tick 0", () => {
    const smf = parseSmf(encodeMidi(demoProject));
    expect(smf.tracks).toHaveLength(1 + demoProject.tracks.length);
    demoProject.tracks.forEach((track, index) => {
      const parsed = smf.tracks[index + 1];
      const names = metaEvents(parsed, 0x03);
      expect(names).toHaveLength(1);
      expect(names[0].tick).toBe(0);
      expect(text(names[0])).toBe(track.name);
      expect(channelEvents(parsed)).toHaveLength(track.notes.length * 2);
      expect(metaEvents(parsed, 0x51)).toHaveLength(0);
      expect(metaEvents(parsed, 0x58)).toHaveLength(0);
    });
  });

  it("writes note-off before note-on at the same tick", () => {
    const lead = parseSmf(encodeMidi(demoProject)).tracks[1];
    const atTick = lead.events.filter((event) => event.tick === 1440 && event.status !== undefined);
    expect(atTick.map((event) => event.status)).toEqual([0x80, 0x90]);
  });

  it("keeps an empty track as name + EOT at length_ticks", () => {
    const smf = parseSmf(
      encodeMidi({ ...demoProject, tracks: [{ ...demoProject.tracks[0], notes: [] }] }),
    );
    expect(smf.ntrks).toBe(2);
    const events = smf.tracks[1].events;
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ tick: 0, meta: 0x03 });
    expect(events[1]).toMatchObject({ tick: demoProject.length_ticks, meta: 0x2f });
  });

  it("still writes a valid file for tracks without notes", () => {
    const project: ProjectView = {
      ...demoProject,
      tracks: demoProject.tracks.map((track) => ({ ...track, notes: [] })),
    };
    const smf = parseSmf(encodeMidi(project));
    expect(smf.ntrks).toBe(4);
    for (const track of smf.tracks.slice(1)) {
      expect(track.events).toHaveLength(2);
      expect(track.events[1].meta).toBe(0x2f);
    }
  });

  it("produces a conductor-only file when the project has no tracks", () => {
    const smf = parseSmf(encodeMidi({ ...demoProject, tracks: [] }));
    expect(smf.ntrks).toBe(1);
    expect(smf.tracks).toHaveLength(1);
    expect(smf.bytes.length).toBe(14 + 8 + 92);
    expect(channelEvents(smf.tracks[0])).toHaveLength(0);
  });
});

describe("encodeMidi same-tick ordering", () => {
  // A note-off is always at tick >= 1 (off = start + max(1, duration), start >= 0),
  // so the tick-0 track name never shares a tick with a note-off in encoded output.
  // §6.1 is therefore asserted where the categories can meet: meta vs on at tick 0,
  // and off vs on (already pitch-sorted) at tick 480.
  const track = parseSmf(
    encodeMidi(
      singleTrack([
        { pitch: 60, start_tick: 0, duration_ticks: 480, velocity: 100 },
        { pitch: 60, start_tick: 0, duration_ticks: 0, velocity: 80 }, // duration clamps to 1
        { pitch: 62, start_tick: 0, duration_ticks: 480, velocity: 70 },
        { pitch: 64, start_tick: 0, duration_ticks: 180, velocity: 50 },
        { pitch: 70, start_tick: 480, duration_ticks: 240, velocity: 90 },
        { pitch: 70, start_tick: 480, duration_ticks: 120, velocity: 90 },
        { pitch: 70, start_tick: 480, duration_ticks: 240, velocity: 60 },
      ]),
    ),
  ).tracks[1];

  it("orders meta, note-offs and note-ons per §6.1 at the same tick", () => {
    const tickZero = track.events.filter((event) => event.tick === 0);
    expect(
      tickZero.map((event) =>
        event.meta === undefined
          ? ["channel", event.status, event.body[0], event.body[1]]
          : ["meta", event.meta, 0, 0],
      ),
    ).toEqual([
      ["meta", 0x03, 0, 0],
      ["channel", 0x90, 60, 80],
      ["channel", 0x90, 60, 100],
      ["channel", 0x90, 62, 70],
      ["channel", 0x90, 64, 50],
    ]);
    // Raw bytes: name meta (2 + 1 length + 6 UTF-8 bytes) + delta 0, then four
    // 4-byte note-ons, each with its own status byte (no running status).
    expect(Array.from(track.body.subarray(10, 26))).toEqual([
      0x00, 0x90, 0x3c, 0x50,
      0x00, 0x90, 0x3c, 0x64,
      0x00, 0x90, 0x3e, 0x46,
      0x00, 0x90, 0x40, 0x32,
    ]);

    const atTick = track.events.filter((event) => event.tick === 480);
    expect(atTick.map((event) => [event.status, event.body[0], event.body[1]])).toEqual([
      [0x80, 60, 0],
      [0x80, 62, 0],
      [0x90, 70, 60],
      [0x90, 70, 90],
      [0x90, 70, 90],
    ]);
  });
});

describe("encodeMidi timing values", () => {
  it("encodes tempo 120 as 500000 µs per quarter", () => {
    const smf = parseSmf(encodeMidi({ ...demoProject, tempo: 120 }));
    expect(metaEvents(smf.tracks[0], 0x51)[0].body).toEqual([0x07, 0xa1, 0x20]);
  });

  it("encodes a 6/8 signature", () => {
    const smf = parseSmf(
      encodeMidi({ ...demoProject, time_signature: { numerator: 6, denominator: 8 } }),
    );
    expect(metaEvents(smf.tracks[0], 0x58)[0].body).toEqual([6, 3, 24, 8]);
  });

  it("uses standard VLQ at the 1/2/3-byte boundaries", () => {
    const ons = [127, 128, 480].map(
      (start) => parseSmf(encodeMidi(singleTrack([{ pitch: 60, start_tick: start, duration_ticks: 1, velocity: 100 }]))).tracks[1].events[1],
    );
    expect(ons[0].delta).toEqual([0x7f]);
    expect(ons[1].delta).toEqual([0x81, 0x00]);
    expect(ons[2].delta).toEqual([0x83, 0x60]);
  });

  it("rounds and clamps pitch and velocity into MIDI ranges", () => {
    const smf = parseSmf(
      encodeMidi(
        singleTrack([
          { pitch: -5, start_tick: 0, duration_ticks: 1, velocity: 0 },
          { pitch: 200, start_tick: 10, duration_ticks: 1, velocity: 200 },
          { pitch: 60.4, start_tick: 20, duration_ticks: 1, velocity: 95.6 },
        ]),
      ),
    );
    const ons = channelEvents(smf.tracks[1]).filter((event) => event.status === 0x90);
    expect(ons.map((event) => event.body)).toEqual([
      [0, 1],
      [127, 127],
      [60, 96],
    ]);
  });

  it("keeps note-off strictly after note-on and clamps negative starts", () => {
    const smf = parseSmf(
      encodeMidi(singleTrack([{ pitch: 60, start_tick: -10, duration_ticks: 0, velocity: 10 }])),
    );
    const [on, off] = channelEvents(smf.tracks[1]);
    expect(on).toMatchObject({ tick: 0, status: 0x90 });
    expect(off).toMatchObject({ tick: 1, status: 0x80 });
  });
});

describe("encodeMidi markers", () => {
  it("writes no loop markers for a linear project but keeps section markers", () => {
    const smf = parseSmf(encodeMidi({ ...demoProject, loop: undefined }));
    const markers = metaEvents(smf.tracks[0], 0x06);
    expect(markers.map(text)).toEqual(["主题 A", "主题 A'"]);
    expect(markers.map((event) => event.tick)).toEqual([0, 3840]);
  });

  it("sorts out-of-order sections by tick without negative deltas", () => {
    const project: ProjectView = {
      ...demoProject,
      loop: undefined,
      sections: [
        { name: "B", start_tick: 3840 },
        { name: "A", start_tick: 0 },
      ],
    };
    const smf = parseSmf(encodeMidi(project));
    const markers = metaEvents(smf.tracks[0], 0x06);
    expect(markers.map((event) => [event.tick, text(event)])).toEqual([
      [0, "A"],
      [3840, "B"],
    ]);
    expect(markers[1].delta).toEqual([0x9e, 0x00]);
    for (const track of smf.tracks) expectAscending(track);
  });

  it("fails on an invalid loop before producing bytes", () => {
    const broken: ProjectView = { ...demoProject, loop: { start_tick: 3840, end_tick: 1920 } };
    expect(() => exportMidi(broken)).toThrow(/Invalid loop/);
    expect(() => encodeMidi(broken)).toThrow(/Invalid loop/);
  });

  it("fails on structural values it cannot encode", () => {
    expect(() => encodeMidi({ ...demoProject, ppq: 0 })).toThrow(/Invalid ppq/);
    expect(() =>
      encodeMidi({ ...demoProject, time_signature: { numerator: 4, denominator: 3 } }),
    ).toThrow(/power of two/);
  });
});

describe("midiFileName / exportMidi", () => {
  it("uses the project id and falls back to project", () => {
    expect(midiFileName(demoProject)).toBe("prj_demo_001.mid");
    expect(midiFileName({ ...demoProject, id: "" })).toBe("project.mid");
  });

  it("returns the encoded bytes with the file name", () => {
    const result = exportMidi(demoProject);
    expect(result.file).toBe("prj_demo_001.mid");
    expect(result.midi).toEqual(encodeMidi(demoProject));
  });
});
