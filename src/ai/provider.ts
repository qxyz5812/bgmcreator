export type AiProviderSettings = { baseUrl: string; model: string; apiKey: string };

export const DEFAULT_PROVIDER: AiProviderSettings = {
  baseUrl: "https://api.openai.com/v1",
  model: "",
  apiKey: "",
};

const STORAGE_KEY = "bgm-tools.ai.provider";
const REQUEST_TIMEOUT_MS = 180_000;
const MAX_ERROR_SNIPPET = 300;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function missingContent(): never {
  throw new Error("Unexpected provider response: missing text content.");
}

/** Storage may be unavailable (privacy mode, opaque origin); callers get defaults. */
function resolveStorage(storage?: Storage): Storage {
  return storage ?? window.localStorage;
}

/**
 * Read provider settings from one JSON blob. Any failure (no storage, bad JSON,
 * wrong field types) falls back to the default without throwing.
 */
export function loadProviderSettings(storage?: Storage): AiProviderSettings {
  try {
    const raw = resolveStorage(storage).getItem(STORAGE_KEY);
    if (raw === null) return { ...DEFAULT_PROVIDER };
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return { ...DEFAULT_PROVIDER };
    return {
      baseUrl: typeof parsed.baseUrl === "string" ? parsed.baseUrl : DEFAULT_PROVIDER.baseUrl,
      model: typeof parsed.model === "string" ? parsed.model : DEFAULT_PROVIDER.model,
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : DEFAULT_PROVIDER.apiKey,
    };
  } catch {
    return { ...DEFAULT_PROVIDER };
  }
}

/** Persist settings; a storage failure only loses persistence, never the in-memory value. */
export function saveProviderSettings(settings: AiProviderSettings, storage?: Storage): void {
  try {
    resolveStorage(storage).setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // localStorage can be unavailable or full; settings stay in memory.
  }
}

/** `{baseUrl}/chat/completions`, tolerant of trailing slashes; "" for a blank base. */
export function chatCompletionsUrl(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, "");
  return base === "" ? "" : `${base}/chat/completions`;
}

export function buildChatRequest(
  settings: AiProviderSettings,
  prompt: string,
): { url: string; init: RequestInit } {
  return {
    url: chatCompletionsUrl(settings.baseUrl),
    init: {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Authorization: `Bearer ${settings.apiKey}`,
      },
      body: JSON.stringify({
        model: settings.model,
        messages: [{ role: "user", content: prompt }],
      }),
    },
  };
}

/** Read `choices[0].message.content`, joining array parts that are `type: "text"`. */
export function extractMessageContent(body: unknown): string {
  if (!isRecord(body)) missingContent();
  const { choices } = body;
  if (!Array.isArray(choices) || choices.length === 0) missingContent();
  const first = choices[0];
  if (!isRecord(first) || !isRecord(first.message)) missingContent();
  const content = first.message.content;
  if (typeof content === "string") {
    if (content.trim() === "") missingContent();
    return content;
  }
  if (Array.isArray(content)) {
    const text = content
      .map((part) =>
        isRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : "",
      )
      .join("");
    if (text.trim() === "") missingContent();
    return text;
  }
  missingContent();
}

/**
 * Ask an OpenAI-compatible provider for one assistant message. Errors never include
 * the API key; request details are never logged. `fetchImpl` is injected so tests can
 * run without Tauri.
 */
export async function requestAiProject(
  settings: AiProviderSettings,
  prompt: string,
  fetchImpl: (input: string, init: RequestInit) => Promise<Response>,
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
    throw new Error(`Request to the AI provider failed: ${messageOf(error)}`);
  }

  if (!response.ok) {
    const snippet = (await response.text()).slice(0, MAX_ERROR_SNIPPET);
    const statusText = response.statusText ? ` ${response.statusText}` : "";
    throw new Error(`Provider returned HTTP ${response.status}${statusText}: ${snippet}`);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    throw new Error(`Provider returned non-JSON response: ${messageOf(error).slice(0, MAX_ERROR_SNIPPET)}`);
  }

  return extractMessageContent(body);
}
