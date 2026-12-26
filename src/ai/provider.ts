export type AiProviderFormat = "openai" | "anthropic" | "gemini";

export type AiProviderSettings = {
  format: AiProviderFormat;
  baseUrl: string;
  model: string;
  apiKey: string;
};

export const PROVIDER_FORMATS: readonly AiProviderFormat[] = ["openai", "anthropic", "gemini"];

const DEFAULT_BASE_URLS: Record<AiProviderFormat, string> = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
};

export function defaultBaseUrl(format: AiProviderFormat): string {
  return DEFAULT_BASE_URLS[format];
}

export function isAiProviderFormat(value: unknown): value is AiProviderFormat {
  return value === "openai" || value === "anthropic" || value === "gemini";
}

export const DEFAULT_PROVIDER: AiProviderSettings = {
  format: "openai",
  baseUrl: defaultBaseUrl("openai"),
  model: "",
  apiKey: "",
};

export const ANTHROPIC_MAX_TOKENS = 8192;

const STORAGE_KEY = "okameinko.ai.provider";
const LEGACY_STORAGE_KEY = "bgm-tools.ai.provider";
const REQUEST_TIMEOUT_MS = 300_000;
const MAX_ERROR_SNIPPET = 300;

const PROVIDER_LABELS: Record<AiProviderFormat, string> = {
  openai: "Provider",
  anthropic: "Anthropic",
  gemini: "Gemini",
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function missingContent(): never {
  throw new Error("Unexpected provider response: missing text content.");
}

function normalizedBaseUrl(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, "");
}

function secretVariants(apiKey: string): string[] {
  const keys = [apiKey.trim(), apiKey].filter(
    (key, index, all) => key.trim() !== "" && all.indexOf(key) === index,
  );
  const variants = new Set<string>();
  for (const key of keys) {
    variants.add(key);
    // JSON bodies escape quotes, backslashes and control characters.
    variants.add(JSON.stringify(key).slice(1, -1));
    try {
      const encoded = encodeURIComponent(key);
      variants.add(encoded);
      variants.add(encoded.replace(/%[0-9A-F]{2}/g, (match) => match.toLowerCase()));
    } catch {
      // Lone surrogates cannot be percent-encoded; the literal variants still apply.
    }
  }
  return [...variants].filter((variant) => variant !== "").sort((a, b) => b.length - a.length);
}

/**
 * Replace any literal, JSON-escaped or percent-encoded form of the configured
 * API key in server-derived error text. An empty key leaves the text unchanged.
 */
export function redactSecrets(
  settings: Pick<AiProviderSettings, "apiKey">,
  text: string,
): string {
  if (text === "") return text;
  return secretVariants(settings.apiKey).reduce(
    (result, secret) => result.split(secret).join("[redacted]"),
    text,
  );
}

/** Redact before slicing so a key crossing the limit cannot leave a prefix behind. */
function redactAndTruncate(
  settings: Pick<AiProviderSettings, "apiKey">,
  text: string,
  limit = MAX_ERROR_SNIPPET,
): string {
  return redactSecrets(settings, redactSecrets(settings, text).slice(0, limit));
}

async function readBodyText(
  settings: Pick<AiProviderSettings, "apiKey">,
  response: Response,
): Promise<string> {
  try {
    return await response.text();
  } catch (error) {
    throw new Error(
      redactSecrets(settings, `Request to the AI provider failed: ${messageOf(error)}`),
    );
  }
}

/** Storage may be unavailable (privacy mode, opaque origin); callers get defaults. */
function resolveStorage(storage?: Storage): Storage {
  return storage ?? window.localStorage;
}

/**
 * Read provider settings from one JSON blob. Any failure (no storage, bad JSON,
 * wrong field types) falls back to the default without throwing. Legacy settings
 * without `format` are read as OpenAI-compatible.
 */
export function loadProviderSettings(storage?: Storage): AiProviderSettings {
  try {
    const store = resolveStorage(storage);
    const raw = store.getItem(STORAGE_KEY) ?? store.getItem(LEGACY_STORAGE_KEY);
    if (raw === null) return { ...DEFAULT_PROVIDER };
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return { ...DEFAULT_PROVIDER };
    const format = isAiProviderFormat(parsed.format) ? parsed.format : "openai";
    return {
      format,
      baseUrl:
        typeof parsed.baseUrl === "string" ? parsed.baseUrl : defaultBaseUrl(format),
      model: typeof parsed.model === "string" ? parsed.model : "",
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
    };
  } catch {
    return { ...DEFAULT_PROVIDER };
  }
}

/** Persist settings; a storage failure only loses persistence, never the in-memory value. */
export function saveProviderSettings(settings: AiProviderSettings, storage?: Storage): void {
  try {
    resolveStorage(storage).setItem(
      STORAGE_KEY,
      JSON.stringify({
        format: settings.format,
        baseUrl: settings.baseUrl,
        model: settings.model,
        apiKey: settings.apiKey,
      }),
    );
  } catch {
    // localStorage can be unavailable or full; settings stay in memory.
  }
}

/**
 * Pick the base URL after switching format: blank values and any known default are
 * replaced with the new format's default; custom URLs are kept as-is.
 */
export function baseUrlForFormatSwitch(
  currentBaseUrl: string,
  nextFormat: AiProviderFormat,
): string {
  const current = normalizedBaseUrl(currentBaseUrl);
  const isDefault = PROVIDER_FORMATS.some(
    (format) => normalizedBaseUrl(defaultBaseUrl(format)) === current,
  );
  if (current === "" || isDefault) return defaultBaseUrl(nextFormat);
  return currentBaseUrl;
}

/** `{baseUrl}/chat/completions`, tolerant of trailing slashes; "" for a blank base. */
export function chatCompletionsUrl(baseUrl: string): string {
  const base = normalizedBaseUrl(baseUrl);
  return base === "" ? "" : `${base}/chat/completions`;
}

export function buildChatRequest(
  settings: AiProviderSettings,
  prompt: string,
): { url: string; init: RequestInit } {
  const base = normalizedBaseUrl(settings.baseUrl);
  const model = settings.model.trim();
  const apiKey = settings.apiKey.trim();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream, application/json",
    // Explicit UA overrides tauri-plugin-http's default so the Magpie gateway can identify this client.
    "User-Agent": "okameinko/0.1.0",
  };

  let url: string;
  let body: unknown;
  if (settings.format === "anthropic") {
    url = `${base}/messages`;
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = "2023-06-01";
    body = {
      model,
      max_tokens: ANTHROPIC_MAX_TOKENS,
      messages: [{ role: "user", content: prompt }],
      stream: true,
    };
  } else if (settings.format === "gemini") {
    url = `${base}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    headers["x-goog-api-key"] = apiKey;
    body = { contents: [{ role: "user", parts: [{ text: prompt }] }] };
  } else {
    url = chatCompletionsUrl(settings.baseUrl);
    headers.Authorization = `Bearer ${apiKey}`;
    body = {
      model,
      messages: [{ role: "user", content: prompt }],
      stream: true,
    };
  }

  return {
    url,
    init: { method: "POST", headers, body: JSON.stringify(body) },
  };
}

function notifyText(
  onText: ((accumulatedText: string) => void) | undefined,
  accumulatedText: string,
): void {
  if (!onText) return;
  try {
    onText(accumulatedText);
  } catch {
    // Best-effort UI notification: a callback bug must never break the stream.
  }
}

/** In-stream `/error` fields are only treated as errors when present and non-empty. */
function nonEmptyError(value: unknown): unknown | undefined {
  if (value === undefined || value === null) return undefined;
  if (value === "") return undefined;
  return value;
}

function streamErrorMessage(format: AiProviderFormat, error: unknown): string {
  if (format !== "anthropic" && typeof error === "string") return error;
  if (isRecord(error) && typeof error.message === "string") return error.message;
  return "unknown";
}

function openaiDeltaText(chunk: unknown): string {
  const choice = isRecord(chunk) && Array.isArray(chunk.choices) ? chunk.choices[0] : undefined;
  const delta = isRecord(choice) ? choice.delta : undefined;
  if (!isRecord(delta)) return "";
  const piece = delta.content;
  if (typeof piece === "string") return piece;
  if (!Array.isArray(piece)) return "";
  return piece
    .map((part) =>
      isRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : "",
    )
    .join("");
}

function anthropicDeltaText(chunk: unknown): string {
  if (!isRecord(chunk) || chunk.type !== "content_block_delta") return "";
  const delta = chunk.delta;
  return isRecord(delta) && delta.type === "text_delta" && typeof delta.text === "string"
    ? delta.text
    : "";
}

function geminiPartsText(parts: unknown): string {
  if (!Array.isArray(parts)) return "";
  return parts
    .map((part) =>
      isRecord(part) && typeof part.text === "string" && part.thought !== true ? part.text : "",
    )
    .join("");
}

function geminiResponseText(body: unknown): string {
  if (!isRecord(body) || !Array.isArray(body.candidates) || body.candidates.length === 0) {
    return "";
  }
  const candidate = body.candidates[0];
  if (!isRecord(candidate) || !isRecord(candidate.content)) return "";
  return geminiPartsText(candidate.content.parts);
}

function openaiMessageText(body: unknown): string {
  if (!isRecord(body)) return "";
  const choices = body.choices;
  if (!Array.isArray(choices) || choices.length === 0) return "";
  const first = choices[0];
  if (!isRecord(first) || !isRecord(first.message)) return "";
  const content = first.message.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      isRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : "",
    )
    .join("");
}

function anthropicMessageText(body: unknown): string {
  if (!isRecord(body) || !Array.isArray(body.content)) return "";
  return body.content
    .map((block) =>
      isRecord(block) && block.type === "text" && typeof block.text === "string" ? block.text : "",
    )
    .join("");
}

/** Extract assistant text from a non-stream JSON response for the given protocol. */
export function extractResponseContent(format: AiProviderFormat, body: unknown): string {
  let text: string;
  if (format === "anthropic") {
    text = anthropicMessageText(body);
  } else if (format === "gemini") {
    text = (Array.isArray(body) ? body : [body]).map(geminiResponseText).join("");
  } else {
    text = openaiMessageText(body);
  }
  if (text.trim() === "") missingContent();
  return text;
}

/** Extract assistant text from one parsed SSE JSON payload. */
function streamChunkText(format: AiProviderFormat, chunk: unknown): string {
  if (format === "anthropic") return anthropicDeltaText(chunk);
  if (format === "gemini") return geminiResponseText(chunk);
  return openaiDeltaText(chunk);
}

/**
 * Concatenate text from an SSE stream in the given protocol's wire format.
 * Only `data:` lines are read. OpenAI ends on `[DONE]`, Anthropic on `message_stop`,
 * Gemini at EOF. Malformed chunks, in-stream error events and read failures throw
 * with a protocol-prefixed message.
 */
export async function readSseContent(
  body: ReadableStream<Uint8Array>,
  format: AiProviderFormat = "openai",
  onText?: (accumulatedText: string) => void,
): Promise<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const label = PROVIDER_LABELS[format];
  let content = "";
  let buffer = "";

  /** Handle one complete line; returns true when the protocol's end marker is seen. */
  function consume(line: string): boolean {
    if (!line.startsWith("data:")) return false;
    const data = line.slice(5).trim();
    if (data === "") return false;
    if (format === "openai" && data === "[DONE]") return true;
    let chunk: unknown;
    try {
      chunk = JSON.parse(data);
    } catch {
      throw new Error(`${label} returned malformed stream chunk.`);
    }
    if (isRecord(chunk)) {
      const error = nonEmptyError(chunk.error);
      if (format === "anthropic") {
        if (chunk.type === "error" || error !== undefined) {
          const message = error === undefined ? "unknown" : streamErrorMessage(format, error);
          throw new Error(`${label} stream error: ${message}`);
        }
      } else if (error !== undefined) {
        throw new Error(`${label} stream error: ${streamErrorMessage(format, error)}`);
      }
    }
    if (format === "anthropic" && isRecord(chunk) && chunk.type === "message_stop") return true;
    const delta = streamChunkText(format, chunk);
    if (delta !== "") {
      content += delta;
      notifyText(onText, content);
    }
    return false;
  }

  let done = false;
  try {
    while (!done) {
      let result: ReadableStreamReadResult<Uint8Array>;
      try {
        result = await reader.read();
      } catch (error) {
        throw new Error(`${label} stream interrupted: ${messageOf(error)}`);
      }
      if (result.done) break;
      buffer += decoder.decode(result.value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (consume(line)) {
          done = true;
          break;
        }
        newline = buffer.indexOf("\n");
      }
    }
    if (!done) {
      buffer += decoder.decode();
      const line = buffer.replace(/\r$/, "");
      if (line !== "") consume(line);
    }
  } finally {
    // Cancel releases the underlying response body (plugin-http waits on Rust) even
    // when we stopped early on [DONE]; a closed stream makes this a harmless no-op.
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }

  if (content.trim() === "") missingContent();
  return content;
}

/**
 * Ask an AI provider for one assistant message using the configured protocol.
 * Errors never include the API key; request details are never logged. `fetchImpl`
 * is injected so tests can run without Tauri.
 */
export async function requestAiProject(
  settings: AiProviderSettings,
  prompt: string,
  fetchImpl: (input: string, init: RequestInit) => Promise<Response>,
  onText?: (accumulatedText: string) => void,
): Promise<string> {
  if (
    settings.baseUrl.trim() === "" ||
    settings.model.trim() === "" ||
    settings.apiKey.trim() === ""
  ) {
    throw new Error("Fill in Base URL, Model and API key first.");
  }

  const { url, init } = buildChatRequest(settings, prompt);
  let response: Response;
  try {
    response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch (error) {
    throw new Error(
      redactSecrets(settings, `Request to the AI provider failed: ${messageOf(error)}`),
    );
  }

  if (!response.ok) {
    const snippet = redactAndTruncate(settings, await readBodyText(settings, response));
    const statusText = response.statusText ? ` ${response.statusText}` : "";
    throw new Error(
      redactSecrets(
        settings,
        `Provider returned HTTP ${response.status}${statusText}: ${snippet}`,
      ),
    );
  }

  const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
  if (contentType.includes("text/event-stream")) {
    if (!response.body) throw new Error("Provider returned no stream body.");
    try {
      return await readSseContent(response.body, settings.format, onText);
    } catch (error) {
      throw new Error(redactSecrets(settings, messageOf(error)));
    }
  }

  // Parse from redacted source text: runtime JSON.parse errors can echo a body
  // preview that cuts a long API key mid-way, so their message is never exposed.
  const responseText = await readBodyText(settings, response);
  let body: unknown;
  try {
    body = JSON.parse(responseText);
  } catch {
    const detail =
      responseText.trim() === ""
        ? "(empty response body)"
        : redactAndTruncate(settings, responseText);
    throw new Error(
      redactSecrets(settings, `Provider returned non-JSON response: ${detail}`),
    );
  }

  const text = extractResponseContent(settings.format, body);
  notifyText(onText, text);
  return text;
}
