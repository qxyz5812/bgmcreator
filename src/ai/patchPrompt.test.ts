import { describe, expect, it } from "vitest";

import demo from "../../crates/music-core/tests/fixtures/demo.json";
import { buildPatchPrompt } from "./patchPrompt";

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
    expect(prompt).toContain("半开区间");
    expect(prompt).toContain("1 起始");
    expect(prompt).toContain("pitch 必须在 0–127");
    expect(prompt).toContain("velocity 必须在 1–127");
    expect(prompt).toContain("duration_ticks 必须 ≥ 1");
    expect(prompt).toContain("不得越过 to_bar");
    expect(prompt).toContain("全部保留");
  });

  it("explains bar to tick conversion and absolute ticks", () => {
    expect(prompt).toContain("bar_ticks = ppq * numerator * 4 / denominator");
    expect(prompt).toContain("(N-1) * bar_ticks");
    expect(prompt).toContain("[(from_bar-1) * bar_ticks, (to_bar-1) * bar_ticks)");
    expect(prompt).toContain("绝对 tick");
  });

  it("asks for one bare JSON object", () => {
    expect(prompt).toContain("只输出一个 JSON 对象");
    expect(prompt.toLowerCase()).toContain("markdown");
  });

  it("never includes provider settings or secrets", () => {
    for (const secret of ["apiKey", "Authorization", "Bearer", "baseUrl", "api_key"]) {
      expect(prompt).not.toContain(secret);
    }
  });
});
