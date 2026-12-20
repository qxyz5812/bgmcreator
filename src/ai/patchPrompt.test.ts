import { describe, expect, it } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import { buildPatchPrompt, buildPatchRepairPrompt, formatPatchErrors } from "./patchPrompt";
import type { SelectedNotesContext } from "./selectionContext";

const selectedNotes: SelectedNotesContext = {
  track_id: "t_lead",
  track_name: "Lead",
  role: "melody",
  notes: [
    {
      index: 3,
      pitch: 72,
      start_tick: 1920,
      duration_ticks: 480,
      velocity: 96,
      bar: 2,
      end_bar: 2,
    },
    {
      index: 4,
      pitch: 76,
      start_tick: 2400,
      duration_ticks: 960,
      velocity: 100,
      bar: 2,
      end_bar: 3,
    },
  ],
  from_bar: 2,
  to_bar: 4,
};

describe("buildPatchPrompt", () => {
  const projectJson = JSON.stringify(demo, null, 2);
  const instruction = "把第 2 小节的旋律改得更紧张";
  const prompt = buildPatchPrompt(projectJson, instruction);

  it("includes the current project JSON and the user instruction", () => {
    expect(prompt).toContain(projectJson);
    expect(prompt).toContain(instruction);
  });

  it("describes the replace_range patch shape", () => {
    expect(prompt).toContain("replace_range");
    expect(prompt).toContain('"op"');
    expect(prompt).toContain("target.track_ids");
    expect(prompt).toContain("from_bar");
    expect(prompt).toContain("to_bar");
    expect(prompt).toContain("payload.notes");
  });

  it("states the range and note limits", () => {
    expect(prompt).toContain("half-open interval");
    expect(prompt).toContain("1-based bar numbers");
    expect(prompt).toContain("pitch must be 0–127");
    expect(prompt).toContain("velocity must be 1–127");
    expect(prompt).toContain("duration_ticks must be ≥ 1");
    expect(prompt).toContain("must not cross the tick upper bound corresponding to to_bar");
    expect(prompt).toContain("are kept");
  });

  it("explains bar to tick conversion and absolute ticks", () => {
    expect(prompt).toContain("bar_ticks = ppq * numerator * 4 / denominator");
    expect(prompt).toContain("(N-1) * bar_ticks");
    expect(prompt).toContain("[(from_bar-1) * bar_ticks, (to_bar-1) * bar_ticks)");
    expect(prompt).toContain("absolute project ticks");
  });

  it("asks for one bare JSON object", () => {
    expect(prompt).toContain("Output only one JSON object");
    expect(prompt.toLowerCase()).toContain("markdown");
  });

  it("states the bars + 1 exclusive limit and full-range replacement semantics", () => {
    expect(prompt).toContain("1 ≤ from_bar < to_bar ≤ project bar count + 1");
    expect(prompt).toContain("to_bar = bar count + 1");
    expect(prompt).toContain("to_tick = (to_bar - 1) * bar_ticks");
    expect(prompt).toContain("to_tick ≤ length_ticks");
    expect(prompt).toContain("replace_range replaces every note");
    expect(prompt).toContain("stay unchanged");
    expect(prompt).toContain("not present in payload.notes is removed");
  });

  it("omits the Selected notes block when no context is provided", () => {
    expect(prompt).not.toContain("## Selected notes");
    expect(buildPatchPrompt(projectJson, instruction, null)).not.toContain("## Selected notes");
  });

  it("never includes provider settings or secrets", () => {
    for (const secret of ["apiKey", "Authorization", "Bearer", "baseUrl", "api_key"]) {
      expect(prompt).not.toContain(secret);
    }
  });

  it("embeds Chinese and mixed-language instructions verbatim", () => {
    const mixed = "把第 2 小节 (bar 2) 的 lead melody 改得更紧张 / make it tenser";
    const mixedPrompt = buildPatchPrompt(projectJson, mixed);
    expect(mixedPrompt).toContain(mixed);
    expect(mixedPrompt).toContain("any language");
    expect(mixedPrompt).toContain("Output only one JSON object");
    expect(mixedPrompt).not.toContain("你是一名游戏");
    expect(mixedPrompt).not.toContain("只输出一个 JSON 对象");
  });

  it("has no CJK text with an ASCII project and English instruction", () => {
    const asciiProject = JSON.stringify(
      {
        schema_version: "1.0",
        id: "prj_ascii",
        title: "ASCII Project",
        ppq: 480,
        tempo: 96,
        time_signature: { numerator: 4, denominator: 4 },
        key: { tonic: "C", mode: "major" },
        length_ticks: 3840,
        metadata: { version: "1", source: { kind: "ai", detail: "external LLM" } },
        tracks: [{ id: "t_lead", name: "Lead", role: "melody", notes: [] }],
        created_at: "2026-12-08T09:00:00Z",
        updated_at: "2026-12-08T09:00:00Z",
      },
      null,
      2,
    );
    const text = buildPatchPrompt(asciiProject, "Make bar 2 melody tenser.");
    expect(text).not.toMatch(/[\u4e00-\u9fff]/);
    expect(text).not.toMatch(/[\u3000-\u303f\uff00-\uffef]/);
  });

  it("includes the Selected notes block with track, notes, range and replacement guidance", () => {
    const withContext = buildPatchPrompt(projectJson, instruction, selectedNotes);
    expect(withContext).toContain("## Selected notes");
    expect(withContext).toContain('track "Lead" (t_lead, role melody): 2 note(s)');
    expect(withContext).toContain("index 3: pitch 72, start_tick 1920, duration_ticks 480, velocity 96, bar 2, end_bar 2");
    expect(withContext).toContain("index 4: pitch 76, start_tick 2400, duration_ticks 960, velocity 100, bar 2, end_bar 3");
    expect(withContext).toContain("from_bar=2, to_bar=4");
    expect(withContext).toContain("[from_bar, to_bar)");
    expect(withContext).toContain('"this part"');
    expect(withContext).toContain("any language");
    expect(withContext).toContain("cannot replace only some notes of a track");
    expect(withContext).toContain("unselected note");
    expect(withContext).toContain("copied unchanged");
    expect(withContext).toContain("id, articulation, slide, etc.");
    expect(withContext).toContain("do not repeat them in payload.notes");
    expect(withContext).toContain("List only this track in target.track_ids");
    expect(withContext).toContain("payload.notes use absolute ticks");
    expect(withContext).toContain("to_tick = (to_bar - 1) * bar_ticks");
    expect(withContext).toContain("to_tick ≤ length_ticks");
    expect(withContext).toContain("last bar keeps to_bar = bar count + 1");
    expect(withContext).toContain(instruction);
    for (const secret of ["apiKey", "Authorization", "Bearer", "baseUrl", "api_key"]) {
      expect(withContext).not.toContain(secret);
    }
  });

  it("keeps the Selected notes block ASCII-only for ASCII data", () => {
    const asciiProject = JSON.stringify({
      schema_version: "1.0",
      id: "prj_ascii",
      title: "ASCII Project",
      ppq: 480,
      tempo: 96,
      time_signature: { numerator: 4, denominator: 4 },
      key: { tonic: "C", mode: "major" },
      length_ticks: 3840,
      metadata: { version: "1", source: { kind: "ai", detail: "external LLM" } },
      tracks: [{ id: "t_lead", name: "Lead", role: "melody", notes: [] }],
      created_at: "2026-12-08T09:00:00Z",
      updated_at: "2026-12-08T09:00:00Z",
    });
    const text = buildPatchPrompt(asciiProject, "Make the selected notes tenser.", {
      ...selectedNotes,
      from_bar: 1,
      to_bar: 2,
    });
    expect(text).not.toMatch(/[\u4e00-\u9fff]/);
    expect(text).not.toMatch(/[\u3000-\u303f\uff00-\uffef]/);
  });
});

describe("buildPatchRepairPrompt", () => {
  const projectJson = JSON.stringify(demo, null, 2);
  const instruction = "把第 2 小节的旋律改得更紧张";
  const previousOutput = '{"op":"replace_range","target":{"track_ids":["t_lead"]}}';
  const errors = [
    'target.from_bar 4 — must be less than to_bar',
    'payload.notes[0].pitch 200 — pitch must be 0–127',
  ];
  const prompt = buildPatchRepairPrompt(projectJson, instruction, previousOutput, errors);

  it("includes the original request, previous output and the project", () => {
    expect(prompt).toContain(instruction);
    expect(prompt).toContain(previousOutput);
    expect(prompt).toContain(projectJson);
  });

  it("includes every error", () => {
    for (const error of errors) expect(prompt).toContain(error);
  });

  it("omits the Selected notes block when no context is provided", () => {
    expect(prompt).not.toContain("## Selected notes");
  });

  it("includes the same Selected notes block on retry with context", () => {
    const withContext = buildPatchRepairPrompt(
      projectJson,
      instruction,
      previousOutput,
      errors,
      selectedNotes,
    );
    expect(withContext).toContain("## Selected notes");
    expect(withContext).toContain('track "Lead" (t_lead, role melody): 2 note(s)');
    expect(withContext).toContain("from_bar=2, to_bar=4");
    expect(withContext).toContain("index 4: pitch 76, start_tick 2400, duration_ticks 960, velocity 100, bar 2, end_bar 3");
    expect(withContext).toContain("cannot replace only some notes of a track");
    expect(withContext).toContain("unselected note");
    expect(withContext).toContain("to_tick ≤ length_ticks");
    expect(withContext).toContain(instruction);
    expect(withContext).toContain(previousOutput);
    for (const error of errors) expect(withContext).toContain(error);
    for (const secret of ["apiKey", "Authorization", "Bearer", "baseUrl", "api_key"]) {
      expect(withContext).not.toContain(secret);
    }
  });

  it("states the bars + 1 limit and full-range replacement semantics on retry", () => {
    expect(prompt).toContain("1 ≤ from_bar < to_bar ≤ project bar count + 1");
    expect(prompt).toContain("to_bar = bar count + 1");
    expect(prompt).toContain("to_tick = (to_bar - 1) * bar_ticks");
    expect(prompt).toContain("to_tick ≤ length_ticks");
    expect(prompt).toContain("replace_range replaces every note");
  });

  it("describes the replace_range patch shape and range limits", () => {
    expect(prompt).toContain("replace_range");
    expect(prompt).toContain('"op"');
    expect(prompt).toContain("target.track_ids");
    expect(prompt).toContain("from_bar");
    expect(prompt).toContain("to_bar");
    expect(prompt).toContain("half-open interval");
    expect(prompt).toContain("1-based bar numbers");
    expect(prompt).toContain("must not cross the tick upper bound corresponding to to_bar");
  });

  it("asks for one bare corrected JSON object", () => {
    expect(prompt).toContain("Output only one JSON object");
    expect(prompt.toLowerCase()).toContain("markdown");
    expect(prompt).toContain("corrected JSON object");
  });

  it("never includes provider settings or secrets", () => {
    for (const secret of ["apiKey", "Authorization", "Bearer", "baseUrl", "api_key"]) {
      expect(prompt).not.toContain(secret);
    }
  });

  it("embeds Chinese and mixed-language instructions verbatim", () => {
    const mixed = "把第 2 小节 (bar 2) 的 lead melody 改得更紧张 / make it tenser";
    const mixedPrompt = buildPatchRepairPrompt(projectJson, mixed, previousOutput, errors);
    expect(mixedPrompt).toContain(mixed);
    expect(mixedPrompt).toContain("any language");
    expect(mixedPrompt).toContain("Output only one JSON object");
    expect(mixedPrompt).not.toContain("你是一名游戏");
    expect(mixedPrompt).not.toContain("只输出一个 JSON 对象");
  });

  it("has no CJK text with an ASCII project and English instruction", () => {
    const asciiProject = JSON.stringify(
      {
        schema_version: "1.0",
        id: "prj_ascii",
        title: "ASCII Project",
        ppq: 480,
        tempo: 96,
        time_signature: { numerator: 4, denominator: 4 },
        key: { tonic: "C", mode: "major" },
        length_ticks: 3840,
        metadata: { version: "1", source: { kind: "ai", detail: "external LLM" } },
        tracks: [{ id: "t_lead", name: "Lead", role: "melody", notes: [] }],
        created_at: "2026-12-08T09:00:00Z",
        updated_at: "2026-12-08T09:00:00Z",
      },
      null,
      2,
    );
    const text = buildPatchRepairPrompt(
      asciiProject,
      "Make bar 2 melody tenser.",
      '{"op":"replace_range","target":{"track_ids":["t_lead"]}}',
      ["target.from_bar 4 — must be less than to_bar"],
    );
    expect(text).not.toMatch(/[\u4e00-\u9fff]/);
    expect(text).not.toMatch(/[\u3000-\u303f\uff00-\uffef]/);
  });
});

describe("formatPatchErrors", () => {
  it("renders one line per issue as 'code path — message'", () => {
    expect(
      formatPatchErrors([
        { code: "range.invalid", path: "target.from_bar", message: "must be < to_bar" },
        { code: "notes.pitch", path: "", message: "pitch must be 0–127" },
      ]),
    ).toEqual(["range.invalid target.from_bar — must be < to_bar", "notes.pitch / — pitch must be 0–127"]);
  });

  it("returns an empty array for no errors", () => {
    expect(formatPatchErrors([])).toEqual([]);
  });
});
