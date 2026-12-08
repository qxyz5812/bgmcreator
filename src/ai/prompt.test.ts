import Ajv2020 from "ajv/dist/2020";
import addFormats from "ajv-formats";
import { describe, expect, it } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import schema from "../../schemas/music-project.schema.json";
import { extractJsonObject } from "./parse";
import { DEFAULT_BRIEF, buildPrompt, type AiBrief } from "./prompt";

const brief: AiBrief = {
  scene: "village",
  style: "jrpg",
  mood: "gentle",
  bars: 8,
  loop: true,
  tempo: 96,
  instruments: "flute, strings",
  description: "night market",
};

const ajv = new Ajv2020({ allErrors: true, strict: false });
addFormats(ajv);
const validate = ajv.compile(schema);

function exampleFrom(prompt: string): unknown {
  const json = extractJsonObject(prompt.slice(prompt.indexOf("## 示例")));
  expect(json).not.toBeNull();
  return JSON.parse(json as string);
}

function expectSchemaValid(value: unknown) {
  const valid = validate(value);
  if (!valid) throw new Error(`Schema errors:\n${JSON.stringify(validate.errors, null, 2)}`);
  expect(valid).toBe(true);
}

describe("buildPrompt", () => {
  const prompt = buildPrompt(brief);

  it("includes every brief value", () => {
    expect(prompt).toContain("village");
    expect(prompt).toContain("jrpg");
    expect(prompt).toContain("gentle");
    expect(prompt).toContain("flute, strings");
    expect(prompt).toContain("night market");
    expect(prompt).toContain("小节数：8");
    expect(prompt).toContain("96 BPM");
  });

  it("states the schema rules the model must follow", () => {
    expect(prompt).toContain("schema_version");
    expect(prompt).toContain('"1.0"');
    expect(prompt).toContain("ppq");
    expect(prompt).toContain("length_ticks");
    expect(prompt).toContain("pitch 0–127");
    expect(prompt).toContain("velocity 1–127");
    expect(prompt).toContain("duration_ticks ≥ 1");
    expect(prompt).toContain("metadata.source.kind");
    expect(prompt).toContain("只输出一个 JSON 对象");
  });

  it("states the key enum, section and harmony shapes", () => {
    expect(prompt).toContain("key = {tonic, mode}");
    expect(prompt).toContain("C / C# / Db");
    expect(prompt).toContain("Bb / B");
    expect(prompt).toContain("mixolydian");
    expect(prompt).toContain("sections 可选");
    expect(prompt).toContain("{id, name, start_tick, end_tick}");
    expect(prompt).toContain("升序");
    expect(prompt).toContain("互不重叠");
    expect(prompt).toContain('{ "points": [{ "tick": 0, "value": 0.35 }, { "tick": 1920, "value": 0.55 }] }');
    expect(prompt).toContain("至少 2 个点");
    expect(prompt).toContain("禁止把 intensity 写成数字");
    expect(prompt).toContain("harmony 可选");
    expect(prompt).toContain("chords: [{id, symbol, start_tick, duration_ticks}]");
    expect(prompt).toContain("progressions?");
    expect(prompt).toContain("tags 是 string[]（≤20 项，每项 1–40）");
  });

  it("states the hard constraints for real output values", () => {
    expect(prompt).toContain("硬约束");
    expect(prompt).toContain("示例固定 2 小节 / 3840 ticks");
    expect(prompt).toContain("禁止照抄 3840");
    expect(prompt).toContain("length_ticks 必须是 15360");
    expect(prompt).toContain("loop.end_tick 必须是 15360");
    expect(prompt).toContain("全工程唯一的新 id");
    expect(prompt).toContain("created_at/updated_at 用当前 RFC3339 UTC");
  });

  it("clamps bars and tempo", () => {
    const high = buildPrompt({ ...brief, bars: 999, tempo: 999 });
    expect(high).toContain("小节数：64");
    expect(high).toContain("length_ticks = 122880");
    expect(high).toContain("400 BPM");

    const low = buildPrompt({ ...brief, bars: 0, tempo: 1 });
    expect(low).toContain("小节数：1");
    expect(low).toContain("length_ticks = 1920");
    expect(low).toContain("20 BPM");
  });

  it("falls back to default bars/tempo for empty or NaN input", () => {
    const text = buildPrompt({ ...brief, bars: Number.NaN, tempo: Number.NaN });
    expect(text).toContain("小节数：8");
    expect(text).toContain("96 BPM");
  });

  it("changes the loop example when loop is off", () => {
    const on = buildPrompt({ ...brief, loop: true });
    const off = buildPrompt({ ...brief, loop: false });
    expect(on).not.toEqual(off);
    expect(on).toContain('"end_tick": 15360');
    expect(on).toContain('"loop"');
    expect(off).toContain("省略 loop 字段");
    expect(off).not.toContain('"loop":');
  });

  it("uses the default brief when no fields are set", () => {
    const text = buildPrompt(DEFAULT_BRIEF);
    expect(text).toContain("小节数：8");
    expect(text).toContain("96 BPM");
    expect(text).toContain("（未指定）");
  });

  it("ends with a valid example project", () => {
    const text = buildPrompt({ ...brief, bars: 8, loop: true });
    const example = exampleFrom(text) as {
      schema_version: string;
      ppq: number;
      tempo: number;
      length_ticks: number;
      loop?: { start_tick: number; end_tick: number };
      tracks: { role: string; notes: { pitch: number; start_tick: number; duration_ticks: number; velocity: number }[] }[];
    };
    expect(example.schema_version).toBe("1.0");
    expect(example.ppq).toBe(480);
    expect(example.tempo).toBe(96);
    expect(example.length_ticks).toBe(3840);
    expect(example.loop).toEqual({ start_tick: 0, end_tick: 3840 });
    expect(example.tracks.length).toBe(2);
    for (const track of example.tracks) {
      expect(["melody", "harmony", "bass", "rhythm", "pad", "percussion", "other"]).toContain(
        track.role,
      );
      for (const note of track.notes) {
        expect(note.pitch).toBeGreaterThanOrEqual(0);
        expect(note.pitch).toBeLessThanOrEqual(127);
        expect(note.velocity).toBeGreaterThanOrEqual(1);
        expect(note.velocity).toBeLessThanOrEqual(127);
        expect(note.start_tick + note.duration_ticks).toBeLessThanOrEqual(example.length_ticks);
      }
    }
  });

  it("passes the formal JSON Schema for loop on/off and the demo fixture", () => {
    for (const loop of [true, false]) {
      const text = buildPrompt({ ...brief, bars: 8, tempo: 120, loop });
      expectSchemaValid(exampleFrom(text));
    }
    expectSchemaValid(demo);
  });

  it("rejects a single-point intensity (the schema needs at least 2)", () => {
    const example = exampleFrom(buildPrompt(brief)) as {
      sections: { intensity: { points: { tick: number; value: number }[] } }[];
    };
    example.sections[0].intensity.points = [{ tick: 0, value: 0.5 }];
    expect(validate(example)).toBe(false);
  });
});
