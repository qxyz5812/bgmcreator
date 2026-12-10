export type AiParseResult = { ok: true; value: unknown } | { ok: false; error: string };

/**
 * Pull the first complete `{...}` block out of arbitrary LLM output, ignoring braces
 * inside strings. Scanning starts at the first `{` and stops at its matching `}`; if
 * that first block is not valid JSON this returns null, even when a later block is
 * valid. Callers that need to keep looking should split the text themselves.
 */
export function extractJsonObject(text: string): string | null {
  const start = text.indexOf("{");
  if (start === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        const candidate = text.slice(start, index + 1);
        try {
          JSON.parse(candidate);
          return candidate;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

export function parseAiProject(text: string): AiParseResult {
  const json = extractJsonObject(text);
  if (json === null) {
    return { ok: false, error: "No complete JSON object found in the text." };
  }
  try {
    return { ok: true, value: JSON.parse(json) as unknown };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parse one `replace_range` patch (contract §8) out of arbitrary LLM text. */
export function parseAiPatch(text: string): AiParseResult {
  const json = extractJsonObject(text);
  if (json === null) {
    return { ok: false, error: "No complete JSON object found in the text." };
  }
  let value: unknown;
  try {
    value = JSON.parse(json) as unknown;
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
  if (!isRecord(value)) {
    return { ok: false, error: 'AI patch must be a JSON object with "op": "replace_range".' };
  }
  if (value.op !== "replace_range") {
    return {
      ok: false,
      error: 'AI patch is not a replace_range patch: expected "op": "replace_range".',
    };
  }
  return { ok: true, value };
}
