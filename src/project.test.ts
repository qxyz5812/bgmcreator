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
});
