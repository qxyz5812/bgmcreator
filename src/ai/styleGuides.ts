import { AI_CREATE_PREFERENCE_GROUPS } from "./preferences";

/** Fixed English arrangement guidance for each Styles stable ID (ai-assistance.md §2.5.5). */
export const STYLE_GUIDANCE: Readonly<Record<string, string>> = {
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

/**
 * Build the `## Style guidance` block for selected Styles IDs, in option-table
 * order. Returns "" when no valid Styles ID is selected.
 */
export function buildStyleGuidance(selectedStyles: readonly string[]): string {
  const selected = new Set(selectedStyles);
  const entries = AI_CREATE_PREFERENCE_GROUPS.styles.options
    .filter((option) => selected.has(option.id))
    .map((option) => `- ${option.id}: ${STYLE_GUIDANCE[option.id] ?? ""}`);
  if (entries.length === 0) return "";
  return [
    "## Style guidance",
    "These style suggestions are soft arrangement guidance, not hard rules; do not add extra JSON fields.",
    ...entries,
  ].join("\n");
}
