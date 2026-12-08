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
});
