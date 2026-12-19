/**
 * Prompt for asking an LLM to turn one natural-language request into a single
 * `replace_range` patch (contract §8). It embeds the current project but never any
 * provider settings or secret.
 */
export function buildPatchPrompt(projectJson: string, instruction: string): string {
  return `You are a game BGM arranger and also a strict JSON generator.
Task: Given the user's request below, make a local modification to the Music Project below, and output only one replace_range patch.

## User request
${instruction}

## Current project (Music Project JSON)
${projectJson}

## Language note
- The user request may be written in any language; treat it as content as written and still follow the required JSON field names, enum values, shapes and rules exactly.

## Output requirements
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
- target.from_bar / to_bar: 1-based bar numbers, half-open interval [from_bar, to_bar); must satisfy 1 ≤ from_bar < to_bar, and to_bar must not exceed the project's bar count.

## Only modify the specified tracks and range
- Only tracks listed in target.track_ids are modified; all other tracks and sections, harmony, metadata, mixer, instrument_ref, adaptive are kept; do not repeat them in the patch.
- Only replace notes of those tracks within [from_bar, to_bar); notes outside the range stay unchanged.
- Bar/tick conversion: bar_ticks = ppq * numerator * 4 / denominator (ppq and time_signature come from the project above).
- Example: bar N starts at (N-1) * bar_ticks; [from_bar, to_bar) maps to tick range [(from_bar-1) * bar_ticks, (to_bar-1) * bar_ticks).

## Note rules
- payload.notes is an array of Notes, shape { "pitch": 0–127 integer, "start_tick": ≥0 integer, "duration_ticks": ≥1 integer, "velocity": 1–127 integer }, with optional articulation (normal/staccato/legato/accent/marcato/tenuto).
- pitch must be 0–127, velocity must be 1–127, duration_ticks must be ≥ 1.
- start_tick uses absolute project ticks (counted from the project start), not an offset within the bar.
- start_tick must fall within the tick range corresponding to the target bar range.
- start_tick + duration_ticks must not cross the tick upper bound corresponding to to_bar (the modification must not spill into the next bar).
- Use integer ticks for all times; do not use seconds, floating-point beats, or direct bar numbers.

Output only that JSON object.`;
}

/** Minimal shape of one validation error, kept dependency-free for testing. */
export type PatchErrorInfo = { code: string; path: string; message: string };

/** One `code path — message` line per error; a blank path becomes "/". */
export function formatPatchErrors(errors: PatchErrorInfo[]): string[] {
  return errors.map((issue) => `${issue.code} ${issue.path || "/"} — ${issue.message}`);
}

/**
 * Second-attempt prompt after a parse or validation failure (contract §8). It repeats
 * the original request and the rejected output plus the concrete errors, but never any
 * provider settings or secret.
 */
export function buildPatchRepairPrompt(
  projectJson: string,
  instruction: string,
  previousOutput: string,
  errors: string[],
): string {
  const errorList = errors.map((error) => `- ${error}`).join("\n");
  return `You are a game BGM arranger and also a strict JSON generator.
Task: The previous local modification to the same Music Project failed parsing or validation. Using the error details below, regenerate a corrected replace_range patch.

## User request
${instruction}

## Current project (Music Project JSON)
${projectJson}

## Previous output (rejected)
${previousOutput}

## Errors to fix
${errorList || "- (none)"}

## Language note
- The user request may be written in any language; treat it as content as written and still follow the required JSON field names, enum values, shapes and rules exactly.

## Output requirements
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
- target.from_bar / to_bar: 1-based bar numbers, half-open interval [from_bar, to_bar); must satisfy 1 ≤ from_bar < to_bar, and to_bar must not exceed the project's bar count.

## Only modify the specified tracks and range
- Only tracks listed in target.track_ids are modified; all other tracks and sections, harmony, metadata, mixer, instrument_ref, adaptive are kept; do not repeat them in the patch.
- Only replace notes of those tracks within [from_bar, to_bar); notes outside the range stay unchanged.
- Bar/tick conversion: bar_ticks = ppq * numerator * 4 / denominator (ppq and time_signature come from the project above).
- Example: bar N starts at (N-1) * bar_ticks; [from_bar, to_bar) maps to tick range [(from_bar-1) * bar_ticks, (to_bar-1) * bar_ticks).

## Note rules
- payload.notes is an array of Notes, shape { "pitch": 0–127 integer, "start_tick": ≥0 integer, "duration_ticks": ≥1 integer, "velocity": 1–127 integer }, with optional articulation (normal/staccato/legato/accent/marcato/tenuto).
- pitch must be 0–127, velocity must be 1–127, duration_ticks must be ≥ 1.
- start_tick uses absolute project ticks (counted from the project start), not an offset within the bar.
- start_tick must fall within the tick range corresponding to the target bar range.
- start_tick + duration_ticks must not cross the tick upper bound corresponding to to_bar (the modification must not spill into the next bar).
- Use integer ticks for all times; do not use seconds, floating-point beats, or direct bar numbers.

Output only that corrected JSON object.`;
}
