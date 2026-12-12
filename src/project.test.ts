import { describe, expect, it } from "vitest";

import demo from "../crates/music-core/tests/fixtures/demo.json";
import { parseProject } from "./project";

describe("parseProject", () => {
  it("parses the demo project", () => {
    const { project, error } = parseProject(JSON.stringify(demo));
    expect(error).toBeNull();
    expect(project?.id).toBe("prj_demo_001");
  });

  it("explains an adaptive manifest and names the project file", () => {
    const text = JSON.stringify({ format: "bgm-tools-adaptive", project_id: "prj_demo_001" });
    expect(parseProject(text).error).toBe(
      "This is an adaptive package manifest, not a project. Open the project JSON that contains schema_version, not prj_demo_001.adaptive.json.",
    );
  });

  it("explains a WAV manifest and names the project file", () => {
    const text = JSON.stringify({ format: "bgm-tools-wav", project_id: "prj_demo_001" });
    expect(parseProject(text).error).toBe(
      "This is a WAV export manifest, not a project. Open the project JSON that contains schema_version, not prj_demo_001.manifest.json.",
    );
  });

  it("still reports a missing schema_version", () => {
    expect(parseProject('{"id":"x"}').error).toBe("Missing schema_version.");
  });

  it("parses the demo sections as name/start_tick pairs", () => {
    const { project } = parseProject(JSON.stringify(demo));
    expect(project?.sections).toEqual([
      { name: "主题 A", start_tick: 0 },
      { name: "主题 A'", start_tick: 3840 },
    ]);
  });

  it("skips bad sections without failing or dropping other fields", () => {
    const text = JSON.stringify({
      ...demo,
      sections: [
        { id: "sec_a", name: "A", start_tick: 0 },
        { name: 1, start_tick: 5 },
        { name: "B" },
        { name: "C", start_tick: "9" },
        null,
        "x",
      ],
    });
    const { project, error } = parseProject(text);
    expect(error).toBeNull();
    expect(project?.sections).toEqual([{ name: "A", start_tick: 0 }]);
    expect(project?.tracks).toHaveLength(3);
  });

  it("leaves sections undefined when the field is missing or not an array", () => {
    expect(parseProject(JSON.stringify({ ...demo, sections: undefined })).project?.sections).toBeUndefined();
    expect(parseProject(JSON.stringify({ ...demo, sections: "nope" })).project?.sections).toBeUndefined();
  });

  it("parses track.stem_id and adaptive.stems id/name pairs", () => {
    const text = JSON.stringify({
      ...demo,
      adaptive: { stems: [{ id: "stem_low", name: "Low layer" }] },
      tracks: demo.tracks.map((track, index) =>
        index === 0 ? { ...track, stem_id: "stem_low" } : track,
      ),
    });
    const { project, error } = parseProject(text);
    expect(error).toBeNull();
    expect(project?.tracks[0].stem_id).toBe("stem_low");
    expect(project?.tracks[1].stem_id).toBeUndefined();
    expect(project?.adaptive).toEqual({ stems: [{ id: "stem_low", name: "Low layer" }] });
  });

  it("skips bad stem entries and non-string stem_ids without failing", () => {
    const text = JSON.stringify({
      ...demo,
      adaptive: {
        stems: [{ id: "stem_a", name: "A" }, { id: 1, name: "B" }, { id: "stem_c" }, null, "x"],
      },
      tracks: demo.tracks.map((track, index) =>
        index === 0 ? { ...track, stem_id: 42 } : track,
      ),
    });
    const { project, error } = parseProject(text);
    expect(error).toBeNull();
    expect(project?.tracks[0].stem_id).toBeUndefined();
    expect(project?.adaptive).toEqual({ stems: [{ id: "stem_a", name: "A" }] });
  });

  it("leaves adaptive undefined when the block is missing, not an object, or has no stems array", () => {
    expect(parseProject(JSON.stringify({ ...demo, adaptive: undefined })).project?.adaptive).toBeUndefined();
    expect(parseProject(JSON.stringify({ ...demo, adaptive: "nope" })).project?.adaptive).toBeUndefined();
    expect(parseProject(JSON.stringify({ ...demo, adaptive: { stems: "nope" } })).project?.adaptive).toBeUndefined();
  });

  it("parses v1.2 segments/parameters/transitions and preserves section_id only when present", () => {
    const { project, error } = parseProject(
      JSON.stringify({
        ...demo,
        adaptive: {
          segments: [
            { id: "seg_a", name: "Theme A", start_tick: 0, end_tick: 3840, section_id: "sec_a" },
            { id: "seg_b", name: "Theme A'", start_tick: 3840, end_tick: 7680 },
          ],
          parameters: [{ id: "param_intensity", name: "intensity", min: 0, max: 1, default: 0 }],
          transitions: [
            {
              id: "tr_a_b",
              from_segment_id: "seg_a",
              to_segment_id: "seg_b",
              kind: "crossfade",
              duration_ticks: 960,
            },
          ],
        },
      }),
    );
    expect(error).toBeNull();
    expect(project?.adaptive).toEqual({
      segments: [
        { id: "seg_a", name: "Theme A", start_tick: 0, end_tick: 3840, section_id: "sec_a" },
        { id: "seg_b", name: "Theme A'", start_tick: 3840, end_tick: 7680 },
      ],
      parameters: [{ id: "param_intensity", name: "intensity", min: 0, max: 1, default: 0 }],
      transitions: [
        {
          id: "tr_a_b",
          from_segment_id: "seg_a",
          to_segment_id: "seg_b",
          kind: "crossfade",
          duration_ticks: 960,
        },
      ],
    });
  });

  it("records empty v1.2 arrays so the exporter can treat them as absent", () => {
    const { project } = parseProject(
      JSON.stringify({ ...demo, adaptive: { segments: [], parameters: [], transitions: [] } }),
    );
    expect(project?.adaptive).toEqual({ segments: [], parameters: [], transitions: [] });
    expect(project?.adaptive?.invalid).toBeUndefined();
  });

  it.each([
    ["a non-array block", { segments: "nope" }, /adaptive\.segments must be an array/],
    ["a non-object entry", { segments: [null] }, /adaptive\.segments\[0\] must be an object/],
    [
      "a missing required field",
      { parameters: [{ id: "p", name: "value", min: 0, max: 1 }] },
      /adaptive\.parameters\[0\] \(id "p"\): "default" must be a finite number/,
    ],
    [
      "a non-integer segment tick",
      { segments: [{ id: "seg", name: "S", start_tick: 0.5, end_tick: 10 }] },
      /adaptive\.segments\[0\] \(id "seg"\): "start_tick" must be an integer/,
    ],
    [
      "a non-string section_id",
      { segments: [{ id: "seg", name: "S", start_tick: 0, end_tick: 10, section_id: 7 }] },
      /adaptive\.segments\[0\] \(id "seg"\): "section_id" must be a string/,
    ],
    [
      "a non-integer transition duration",
      {
        transitions: [
          {
            id: "tr",
            from_segment_id: "seg",
            to_segment_id: "seg",
            kind: "cut",
            duration_ticks: 1.5,
          },
        ],
      },
      /adaptive\.transitions\[0\] \(id "tr"\): "duration_ticks" must be an integer/,
    ],
  ])("marks adaptive invalid for %s without crashing", (_label, adaptive, pattern) => {
    const { project, error } = parseProject(JSON.stringify({ ...demo, adaptive }));
    expect(error).toBeNull();
    expect(project?.adaptive?.invalid).toMatch(pattern);
  });
});
