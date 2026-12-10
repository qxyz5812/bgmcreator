import { describe, expect, it } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import { extractJsonObject, parseAiProject, parseAiPatch } from "./parse";

describe("extractJsonObject", () => {
  it("returns bare JSON", () => {
    expect(extractJsonObject('{"a":1}')).toBe('{"a":1}');
  });

  it("strips ```json fences", () => {
    expect(extractJsonObject('```json\n{"a": 1}\n```')).toBe('{"a": 1}');
  });

  it("handles prose before and after the object", () => {
    expect(extractJsonObject('Here is the project:\n{"a": 1}\nThanks!')).toBe('{"a": 1}');
  });

  it("ignores braces inside strings and escapes", () => {
    const text = '{"text":"a { b } c \\" }","n":1}';
    expect(extractJsonObject(text)).toBe(text);
  });

  it("handles nested objects", () => {
    const text = '{"a":{"b":{"c":1}}}';
    expect(extractJsonObject(text)).toBe(text);
  });

  it("returns the first of multiple objects", () => {
    expect(extractJsonObject('{"a":1}{"b":2}')).toBe('{"a":1}');
  });

  it("returns null for text without a complete object", () => {
    expect(extractJsonObject("")).toBeNull();
    expect(extractJsonObject("no json here")).toBeNull();
    expect(extractJsonObject('{"a": 1')).toBeNull();
    expect(extractJsonObject("{not json}")).toBeNull();
  });

  it("returns null when the first complete object is invalid", () => {
    // Known limit: scanning starts at the first `{`; a broken first block wins over
    // a later valid object.
    expect(extractJsonObject('{not json}{"a":1}')).toBeNull();
    expect(extractJsonObject('{broken} then {"a":1}')).toBeNull();
  });

  it("extracts the demo fixture", () => {
    const json = extractJsonObject(JSON.stringify(demo, null, 2));
    expect(json).not.toBeNull();
    expect(JSON.parse(json as string)).toEqual(demo);
  });
});

describe("parseAiProject", () => {
  it("parses the demo fixture inside ```json fences", () => {
    const text = `\`\`\`json\n${JSON.stringify(demo, null, 2)}\n\`\`\``;
    const result = parseAiProject(text);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual(demo);
  });

  it("reports an error when no object is present", () => {
    const result = parseAiProject("the model refused");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("No complete JSON object");
  });
});

describe("parseAiPatch", () => {
  const patch = {
    op: "replace_range",
    target: { track_ids: ["t_lead"], from_bar: 2, to_bar: 3 },
    payload: {
      notes: [{ pitch: 76, start_tick: 1920, duration_ticks: 480, velocity: 100 }],
    },
  };

  it("parses a bare replace_range patch", () => {
    const result = parseAiPatch(JSON.stringify(patch));
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual(patch);
  });

  it("parses a patch inside ```json fences", () => {
    const result = parseAiPatch(`\`\`\`json\n${JSON.stringify(patch, null, 2)}\n\`\`\``);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual(patch);
  });

  it("parses a patch with prose before and after", () => {
    const result = parseAiPatch(`Here is the patch:\n${JSON.stringify(patch)}\nDone.`);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.value).toEqual(patch);
  });

  it("rejects a JSON array with no object", () => {
    const result = parseAiPatch("[1, 2, 3]");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("No complete JSON object");
  });

  it("rejects non-JSON text", () => {
    const result = parseAiPatch("the model refused");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("No complete JSON object");
  });

  it("rejects an object whose op is not replace_range", () => {
    const result = parseAiPatch('{"op":"replace_all","target":{}}');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("replace_range");
  });
});
