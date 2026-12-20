import type { SelectedNotesContext } from "./selectionContext";

const PATCH_SPEC = `## Output requirements
- Output only one JSON object; no markdown code fences, no explanations, no comments.
- The JSON must be directly parseable by JSON.parse.
- The object shape is fixed:
{
  "op": "replace_range",
  "target": { "track_ids": ["t_lead"], "from_bar": 2, "to_bar": 3 },
  "payload": { "notes": [ { "pitch": 76, "start_tick": 1920, "duration_ticks": 480, "velocity": 100 } ] }
}
- op must be "replace_range".
- target.track_ids: array of track ids to modify, at least one, and each must exist in the project above.
- target.from_bar / to_bar: 1-based bar numbers, half-open interval [from_bar, to_bar); must satisfy 1 ≤ from_bar < to_bar ≤ project bar count + 1. to_bar is the exclusive end; to edit the last bar write to_bar = bar count + 1.
- Bar/tick conversion: bar_ticks = ppq * numerator * 4 / denominator (ppq and time_signature come from the project above).
- Example: bar N starts at (N-1) * bar_ticks; [from_bar, to_bar) maps to tick range [(from_bar-1) * bar_ticks, (to_bar-1) * bar_ticks). Its upper bound to_tick = (to_bar - 1) * bar_ticks must not exceed length_ticks.

## Only modify the specified tracks and range
- Only tracks listed in target.track_ids are modified; all other tracks and sections, harmony, metadata, mixer, instrument_ref, adaptive are kept untouched; do not repeat them in the patch.
- replace_range replaces every note on each target track whose start_tick falls in the target tick range; notes whose start_tick is outside the range stay unchanged.
- payload.notes is the complete new note set for the target range on target tracks: any note of a target track that starts inside the range and is not present in payload.notes is removed.

## Note rules
- payload.notes is an array of Notes, shape { "pitch": 0–127 integer, "start_tick": ≥0 integer, "duration_ticks": ≥1 integer, "velocity": 1–127 integer }, with optional fields such as id, articulation (normal/staccato/legato/accent/marcato/tenuto) and slide. Re-emit optional fields unchanged when keeping an existing note.
- pitch must be 0–127, velocity must be 1–127, duration_ticks must be ≥ 1.
- start_tick uses absolute project ticks (counted from the project start), not an offset within the bar.
- start_tick must fall within the tick range corresponding to the target bar range.
- start_tick + duration_ticks must not cross the tick upper bound corresponding to to_bar (the modification must not spill into the next bar). That bound is to_tick = (to_bar - 1) * bar_ticks and to_tick ≤ length_ticks.
- Use integer ticks for all times; do not use seconds, floating-point beats, or direct bar numbers.`;

const LANGUAGE_NOTE = `## Language note
- The user request may be written in any language; treat it as content as written and still follow the required JSON field names, enum values, shapes and rules exactly.`;

function selectedNotesSection(selectedNotes?: SelectedNotesContext | null): string {
  if (!selectedNotes || selectedNotes.notes.length === 0) return "";
  const noteLines = selectedNotes.notes
    .map(
      (note) =>
        `- index ${note.index}: pitch ${note.pitch}, start_tick ${note.start_tick}, duration_ticks ${note.duration_ticks}, velocity ${note.velocity}, bar ${note.bar}, end_bar ${note.end_bar}`,
    )
    .join("\n");
  return `## Selected notes
The user's current editor selection is on track "${selectedNotes.track_name}" (${selectedNotes.track_id}, role ${selectedNotes.role}): ${selectedNotes.notes.length} note(s).
Minimal covering range: from_bar=${selectedNotes.from_bar}, to_bar=${selectedNotes.to_bar}; [from_bar, to_bar) maps to tick range [(from_bar - 1) * bar_ticks, (to_bar - 1) * bar_ticks) and replaces notes whose start_tick falls in that range.
${noteLines}
- If the user's request refers to the selected notes, "this part", "selected notes", "them" or similar wording (in any language), it means exactly these notes. If the user explicitly specifies another track, bar or range, follow the explicit request instead.
- replace_range cannot replace only some notes of a track: it replaces every note on the target track whose start_tick falls in the target bar range. To modify only the selected notes, choose the minimal covering from_bar/to_bar above and put in payload.notes both the modified selected notes and every unselected note of that track whose start_tick is inside the range, copied unchanged with all optional fields (id, articulation, slide, etc.); do not drop them.
- Notes outside the range are kept automatically; do not repeat them in payload.notes. List only this track in target.track_ids unless the user explicitly asks for other tracks.
- payload.notes use absolute ticks; selected notes start inside the range and their end must not exceed to_tick = (to_bar - 1) * bar_ticks, with to_tick ≤ length_ticks. The last bar keeps to_bar = bar count + 1.`;
}

/**
 * Prompt for asking an LLM to turn one natural-language request into a single
 * `replace_range` patch (contract §8). It embeds the current project and optional
 * selected-notes context but never any provider settings or secret.
 */
export function buildPatchPrompt(
  projectJson: string,
  instruction: string,
  selectedNotes?: SelectedNotesContext | null,
): string {
  const sections = [
    `You are a game BGM arranger and also a strict JSON generator.
Task: Given the user's request below, make a local modification to the Music Project below, and output only one replace_range patch.`,
    `## User request\n${instruction}`,
    `## Current project (Music Project JSON)\n${projectJson}`,
  ];
  const notes = selectedNotesSection(selectedNotes);
  if (notes) sections.push(notes);
  sections.push(LANGUAGE_NOTE, PATCH_SPEC, "Output only that JSON object.");
  return sections.join("\n\n");
}

/** Minimal shape of one validation error, kept dependency-free for testing. */
export type PatchErrorInfo = { code: string; path: string; message: string };

/** One `code path — message` line per error; a blank path becomes "/". */
export function formatPatchErrors(errors: PatchErrorInfo[]): string[] {
  return errors.map((issue) => `${issue.code} ${issue.path || "/"} — ${issue.message}`);
}

/**
 * Second-attempt prompt after a parse or validation failure (contract §8). It repeats
 * the original request, any selected-notes context, the rejected output and the
 * concrete errors, but never any provider settings or secret.
 */
export function buildPatchRepairPrompt(
  projectJson: string,
  instruction: string,
  previousOutput: string,
  errors: string[],
  selectedNotes?: SelectedNotesContext | null,
): string {
  const errorList = errors.map((error) => `- ${error}`).join("\n");
  const sections = [
    `You are a game BGM arranger and also a strict JSON generator.
Task: The previous local modification to the same Music Project failed parsing or validation. Using the error details below, regenerate a corrected replace_range patch.`,
    `## User request\n${instruction}`,
    `## Current project (Music Project JSON)\n${projectJson}`,
  ];
  const notes = selectedNotesSection(selectedNotes);
  if (notes) sections.push(notes);
  sections.push(
    `## Previous output (rejected)\n${previousOutput}`,
    `## Errors to fix\n${errorList || "- (none)"}`,
    LANGUAGE_NOTE,
    PATCH_SPEC,
    "Output only that corrected JSON object.",
  );
  return sections.join("\n\n");
}
