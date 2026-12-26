import { describe, expect, it } from "vitest";

import { AI_CREATE_PREFERENCE_GROUPS } from "./preferences";
import { STYLE_GUIDANCE, buildStyleGuidance } from "./styleGuides";

const EXPECTED: Record<string, string> = {
  chiptune:
    "Use a compact set of pulse, triangle, and noise-like voices; write short, memorable hooks with arpeggiated chords, simple bass patterns, and loop-friendly 4- or 8-bar phrasing.",
  jrpg: "Lead with a memorable melody over changing harmony, supported by a clear bass line and light rhythmic or arpeggiated accompaniment; shape phrases with call-and-response and a warm, story-driven arc.",
  orchestral:
    "Use idiomatic sections (strings, woodwinds, brass, percussion) with balanced voicings and clear melody/accompaniment roles; vary density and register across phrases and keep smooth voice leading.",
  fantasy:
    "Combine a lyrical, folk-like or modal melody with harp- or string-like accompaniment and gentle dynamic swells; favor open intervals, flowing arpeggios, and a sense of wonder over dense rhythms.",
  ambient:
    "Prioritize slow harmonic movement, sustained pads, spacious textures, and sparse melodic fragments; leave long decays and rests, avoid busy percussion, and let layers evolve gradually.",
  jazz: "Use extended chord colors, a walking or syncopated bass, and swing-like phrasing; leave room for a clear lead line and comping-style accompaniment with tasteful chromatic motion.",
  cinematic:
    "Build a clear emotional arc with layered pads, strings or brass swells, assertive percussion, and a memorable theme; use dynamic contrast, ostinato patterns, and strong section changes to support a scene.",
  electronic:
    "Use pulsing synth bass, sequenced arpeggios or rhythmic patterns, and polished pad or lead layers; build energy through repetition and contrast with clear 4- or 8-bar phrasing and a loop-friendly structure.",
};

describe("styleGuides", () => {
  it("contains the exact fixed English guidance for all eight Styles IDs in option order", () => {
    const ids = AI_CREATE_PREFERENCE_GROUPS.styles.options.map((option) => option.id);
    expect(ids).toEqual([
      "chiptune",
      "jrpg",
      "orchestral",
      "fantasy",
      "ambient",
      "jazz",
      "cinematic",
      "electronic",
    ]);
    expect(Object.keys(EXPECTED)).toEqual(ids);
    for (const id of ids) {
      expect(STYLE_GUIDANCE[id], id).toBe(EXPECTED[id]);
      expect(STYLE_GUIDANCE[id], id).not.toMatch(/[\u3000-\u303f\u3040-\u30ff\u3400-\u9fff\uff00-\uffef]/);
    }
  });

  it("returns an empty block when no valid Styles ID is selected", () => {
    expect(buildStyleGuidance([])).toBe("");
    expect(buildStyleGuidance(["unknown"])).toBe("");
    expect(buildStyleGuidance(["free-text"])).toBe("");
  });

  it("emits selected IDs in option-table order with the fixed header", () => {
    const block = buildStyleGuidance(["jazz", "chiptune", "jazz", "unknown"]);
    expect(block).toBe(
      [
        "## Style guidance",
        "These style suggestions are soft arrangement guidance, not hard rules; do not add extra JSON fields.",
        `- chiptune: ${EXPECTED.chiptune}`,
        `- jazz: ${EXPECTED.jazz}`,
      ].join("\n"),
    );
    expect(block).not.toMatch(/[\u3000-\u303f\u3040-\u30ff\u3400-\u9fff\uff00-\uffef]/);
  });

  it("lists all eight in option order regardless of selection order", () => {
    const reversed = [...AI_CREATE_PREFERENCE_GROUPS.styles.options]
      .reverse()
      .map((option) => option.id);
    const lines = buildStyleGuidance(reversed).split("\n");
    expect(lines.slice(2)).toEqual(
      AI_CREATE_PREFERENCE_GROUPS.styles.options.map(
        (option) => `- ${option.id}: ${EXPECTED[option.id]}`,
      ),
    );
  });
});
