import { describe, expect, it, vi } from "vitest";

import {
  ANTHROPIC_MAX_TOKENS,
  DEFAULT_PROVIDER,
  baseUrlForFormatSwitch,
  buildChatRequest,
  chatCompletionsUrl,
  defaultBaseUrl,
  extractResponseContent,
  isAiProviderFormat,
  loadProviderSettings,
  readSseContent,
  redactSecrets,
  requestAiProject,
  saveProviderSettings,
  type AiProviderFormat,
  type AiProviderSettings,
} from "./provider";

const STORAGE_KEY = "okameinko.ai.provider";
const LEGACY_STORAGE_KEY = "bgm-tools.ai.provider";

function memoryStorage(initial?: Record<string, string>): Storage {
  const map = new Map(Object.entries(initial ?? {}));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
    clear: () => map.clear(),
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    get length() {
      return map.size;
    },
  } as Storage;
}

const settings: AiProviderSettings = {
  format: "openai",
  baseUrl: "https://api.example.com/v1",
  model: "test-model",
  apiKey: "test-key",
};

async function failureOf(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error("expected the promise to reject");
}

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

function sseResponse(chunks: string[]): Response {
  return new Response(streamOf(chunks), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("loadProviderSettings / saveProviderSettings", () => {
  it("defaults to OpenAI-compatible settings", () => {
    expect(loadProviderSettings(memoryStorage())).toEqual(DEFAULT_PROVIDER);
    expect(DEFAULT_PROVIDER).toEqual({
      format: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "",
      apiKey: "",
    });
    expect(defaultBaseUrl("openai")).toBe("https://api.openai.com/v1");
    expect(defaultBaseUrl("anthropic")).toBe("https://api.anthropic.com/v1");
    expect(defaultBaseUrl("gemini")).toBe("https://generativelanguage.googleapis.com/v1beta");
  });

  it("recognizes only the supported formats", () => {
    expect(isAiProviderFormat("openai")).toBe(true);
    expect(isAiProviderFormat("anthropic")).toBe(true);
    expect(isAiProviderFormat("gemini")).toBe(true);
    expect(isAiProviderFormat("azure")).toBe(false);
    expect(isAiProviderFormat(undefined)).toBe(false);
  });

  it("returns defaults for broken JSON and non-objects", () => {
    expect(loadProviderSettings(memoryStorage({ [STORAGE_KEY]: "{not json" }))).toEqual(
      DEFAULT_PROVIDER,
    );
    expect(loadProviderSettings(memoryStorage({ [STORAGE_KEY]: "null" }))).toEqual(
      DEFAULT_PROVIDER,
    );
    expect(loadProviderSettings(memoryStorage({ [STORAGE_KEY]: "[]" }))).toEqual(
      DEFAULT_PROVIDER,
    );
    expect(loadProviderSettings(memoryStorage({ [STORAGE_KEY]: "42" }))).toEqual(
      DEFAULT_PROVIDER,
    );
  });

  it("migrates legacy settings without format as openai and keeps their fields", () => {
    const raw = JSON.stringify({
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "llama3",
      apiKey: "local-key",
    });
    expect(loadProviderSettings(memoryStorage({ [STORAGE_KEY]: raw }))).toEqual({
      format: "openai",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "llama3",
      apiKey: "local-key",
    });
  });

  it("falls back to openai for an invalid format and keeps string fields", () => {
    const raw = JSON.stringify({
      format: "azure",
      baseUrl: "https://api.example.com/v1",
      model: "m",
      apiKey: "k",
    });
    expect(loadProviderSettings(memoryStorage({ [STORAGE_KEY]: raw }))).toEqual({
      format: "openai",
      baseUrl: "https://api.example.com/v1",
      model: "m",
      apiKey: "k",
    });
  });

  it("uses the format default baseUrl when missing or not a string, but keeps empty strings", () => {
    const missing = JSON.stringify({ format: "anthropic", model: "m" });
    expect(loadProviderSettings(memoryStorage({ [STORAGE_KEY]: missing }))).toEqual({
      format: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      model: "m",
      apiKey: "",
    });

    const wrong = JSON.stringify({ format: "gemini", baseUrl: 42, model: "m", apiKey: true });
    expect(loadProviderSettings(memoryStorage({ [STORAGE_KEY]: wrong }))).toEqual({
      format: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "m",
      apiKey: "",
    });

    const empty = JSON.stringify({ format: "anthropic", baseUrl: "", model: 7, apiKey: null });
    expect(loadProviderSettings(memoryStorage({ [STORAGE_KEY]: empty }))).toEqual({
      format: "anthropic",
      baseUrl: "",
      model: "",
      apiKey: "",
    });
  });

  it("survives a storage that throws on access", () => {
    const storage = {
      getItem: () => {
        throw new Error("denied");
      },
    } as unknown as Storage;
    expect(loadProviderSettings(storage)).toEqual(DEFAULT_PROVIDER);
  });

  it("writes all four fields and round-trips through save and load", () => {
    const storage = memoryStorage();
    const anthropic: AiProviderSettings = {
      format: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-3-5-sonnet-latest",
      apiKey: "sk-ant-test",
    };
    saveProviderSettings(anthropic, storage);
    expect(JSON.parse(storage.getItem(STORAGE_KEY) ?? "{}")).toEqual({
      format: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-3-5-sonnet-latest",
      apiKey: "sk-ant-test",
    });
    expect(loadProviderSettings(storage)).toEqual(anthropic);
  });

  it("swallows a storage that throws on write", () => {
    const storage = {
      setItem: () => {
        throw new Error("quota");
      },
    } as unknown as Storage;
    expect(() => saveProviderSettings(settings, storage)).not.toThrow();
  });

  it("prefers the new storage key over the legacy key", () => {
    const storage = memoryStorage({
      [STORAGE_KEY]: JSON.stringify({
        format: "gemini",
        baseUrl: "https://new.example/v1",
        model: "new",
        apiKey: "new-key",
      }),
      [LEGACY_STORAGE_KEY]: JSON.stringify({
        format: "anthropic",
        baseUrl: "https://old.example/v1",
        model: "old",
        apiKey: "old-key",
      }),
    });
    expect(loadProviderSettings(storage)).toEqual({
      format: "gemini",
      baseUrl: "https://new.example/v1",
      model: "new",
      apiKey: "new-key",
    });
  });

  it("falls back to the legacy key only when the new key is missing", () => {
    const legacy = JSON.stringify({
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "llama3",
      apiKey: "legacy",
    });
    expect(loadProviderSettings(memoryStorage({ [LEGACY_STORAGE_KEY]: legacy }))).toEqual({
      format: "openai",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "llama3",
      apiKey: "legacy",
    });
  });

  it("does not fall back to the legacy key when the new key exists with invalid JSON", () => {
    const legacy = JSON.stringify({
      format: "anthropic",
      baseUrl: "https://old.example/v1",
      model: "old",
      apiKey: "old",
    });
    const storage = memoryStorage({
      [STORAGE_KEY]: "{not json",
      [LEGACY_STORAGE_KEY]: legacy,
    });
    expect(loadProviderSettings(storage)).toEqual(DEFAULT_PROVIDER);
  });

  it("saves to the new key without deleting the legacy key", () => {
    const storage = memoryStorage({ [LEGACY_STORAGE_KEY]: "legacy" });
    saveProviderSettings(settings, storage);
    expect(JSON.parse(storage.getItem(STORAGE_KEY) ?? "{}")).toEqual({
      format: settings.format,
      baseUrl: settings.baseUrl,
      model: settings.model,
      apiKey: settings.apiKey,
    });
    expect(storage.getItem(LEGACY_STORAGE_KEY)).toBe("legacy");
  });
});

describe("redactSecrets", () => {
  it("leaves text unchanged for an empty or whitespace-only key", () => {
    expect(redactSecrets({ apiKey: "" }, "text")).toBe("text");
    expect(redactSecrets({ apiKey: "   " }, "a   b")).toBe("a   b");
  });

  it("redacts trimmed, raw, JSON-escaped and percent-encoded forms", () => {
    const key = 'a"b\\c d/e';
    expect(redactSecrets({ apiKey: `  ${key}  ` }, `x ${key} y`)).toBe("x [redacted] y");
    const jsonEscaped = JSON.stringify(key).slice(1, -1);
    expect(jsonEscaped).not.toBe(key);
    expect(redactSecrets({ apiKey: key }, `body ${jsonEscaped}`)).toBe("body [redacted]");
    const encoded = encodeURIComponent(key);
    expect(redactSecrets({ apiKey: key }, `url ${encoded}`)).toBe("url [redacted]");
    const lowerHex = encoded.replace(/%[0-9A-F]{2}/g, (match) => match.toLowerCase());
    expect(redactSecrets({ apiKey: key }, `url ${lowerHex}`)).toBe("url [redacted]");
  });
});

describe("baseUrlForFormatSwitch", () => {
  it("replaces any format default or a blank URL with the new format default", () => {
    expect(baseUrlForFormatSwitch("https://api.openai.com/v1", "anthropic")).toBe(
      "https://api.anthropic.com/v1",
    );
    expect(baseUrlForFormatSwitch("  https://api.openai.com/v1///  ", "gemini")).toBe(
      "https://generativelanguage.googleapis.com/v1beta",
    );
    expect(baseUrlForFormatSwitch("https://api.anthropic.com/v1/", "openai")).toBe(
      "https://api.openai.com/v1",
    );
    expect(baseUrlForFormatSwitch("", "anthropic")).toBe("https://api.anthropic.com/v1");
    expect(baseUrlForFormatSwitch("   ", "gemini")).toBe(
      "https://generativelanguage.googleapis.com/v1beta",
    );
  });

  it("keeps a custom base URL unchanged", () => {
    expect(baseUrlForFormatSwitch("http://127.0.0.1:11434/v1/", "anthropic")).toBe(
      "http://127.0.0.1:11434/v1/",
    );
  });
});

describe("chatCompletionsUrl", () => {
  it("appends the path without trailing slashes", () => {
    expect(chatCompletionsUrl("https://api.openai.com/v1")).toBe(
      "https://api.openai.com/v1/chat/completions",
    );
  });

  it("strips one or many trailing slashes", () => {
    expect(chatCompletionsUrl("https://api.openai.com/v1/")).toBe(
      "https://api.openai.com/v1/chat/completions",
    );
    expect(chatCompletionsUrl("https://api.openai.com/v1///")).toBe(
      "https://api.openai.com/v1/chat/completions",
    );
  });

  it("keeps a base path", () => {
    expect(chatCompletionsUrl("http://127.0.0.1:11434/v1/")).toBe(
      "http://127.0.0.1:11434/v1/chat/completions",
    );
  });

  it("returns empty for a blank base", () => {
    expect(chatCompletionsUrl("   ")).toBe("");
  });
});

describe("buildChatRequest", () => {
  it("builds an OpenAI-compatible POST with auth and a single user message", () => {
    const { url, init } = buildChatRequest(settings, "make a theme");
    expect(url).toBe("https://api.example.com/v1/chat/completions");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      "Content-Type": "application/json",
      Accept: "text/event-stream, application/json",
      Authorization: "Bearer test-key",
      "User-Agent": "okameinko/0.1.0",
    });
    expect(JSON.parse(init.body as string)).toEqual({
      model: "test-model",
      messages: [{ role: "user", content: "make a theme" }],
      stream: true,
    });
  });

  it("trims model/API key, strips trailing slashes and sends the prompt unchanged for openai", () => {
    const prompt = "  keep prompt whitespace\n";
    const { url, init } = buildChatRequest(
      {
        format: "openai",
        baseUrl: "https://api.example.com/v1///",
        model: "  test-model  ",
        apiKey: "  test-key  ",
      },
      prompt,
    );
    expect(url).toBe("https://api.example.com/v1/chat/completions");
    expect(init.headers).toMatchObject({ Authorization: "Bearer test-key" });
    expect(JSON.parse(init.body as string)).toEqual({
      model: "test-model",
      messages: [{ role: "user", content: prompt }],
      stream: true,
    });
  });

  it("builds an Anthropic Messages request", () => {
    const { url, init } = buildChatRequest(
      {
        format: "anthropic",
        baseUrl: "https://api.anthropic.com/v1///",
        model: "  claude-3-5-sonnet-latest  ",
        apiKey: "  ant-key  ",
      },
      "write a theme",
    );
    expect(ANTHROPIC_MAX_TOKENS).toBe(8192);
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      "Content-Type": "application/json",
      Accept: "text/event-stream, application/json",
      "User-Agent": "okameinko/0.1.0",
      "x-api-key": "ant-key",
      "anthropic-version": "2023-06-01",
    });
    expect(JSON.parse(init.body as string)).toEqual({
      model: "claude-3-5-sonnet-latest",
      max_tokens: 8192,
      messages: [{ role: "user", content: "write a theme" }],
      stream: true,
    });
  });

  it("builds a Gemini streamGenerateContent request with an encoded model and key header", () => {
    const { url, init } = buildChatRequest(
      {
        format: "gemini",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta/",
        model: "  gemini 2.5/flash  ",
        apiKey: "  gem-key  ",
      },
      "write a theme",
    );
    expect(url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini%202.5%2Fflash:streamGenerateContent?alt=sse",
    );
    expect(url).not.toContain("gem-key");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      "Content-Type": "application/json",
      Accept: "text/event-stream, application/json",
      "User-Agent": "okameinko/0.1.0",
      "x-goog-api-key": "gem-key",
    });
    expect(JSON.parse(init.body as string)).toEqual({
      contents: [{ role: "user", parts: [{ text: "write a theme" }] }],
    });
  });
});

describe("extractResponseContent", () => {
  it("reads OpenAI string content", () => {
    const body = { choices: [{ message: { content: '{"a":1}' } }] };
    expect(extractResponseContent("openai", body)).toBe('{"a":1}');
  });

  it("joins OpenAI text parts of array content", () => {
    const body = {
      choices: [
        {
          message: {
            content: [
              { type: "text", text: '{"a":' },
              { type: "image_url", image_url: { url: "x" } },
              { type: "text", text: "1}" },
            ],
          },
        },
      ],
    };
    expect(extractResponseContent("openai", body)).toBe('{"a":1}');
  });

  it("rejects missing or empty OpenAI content", () => {
    for (const body of [
      {},
      { choices: [] },
      { choices: [{ message: {} }] },
      { choices: [{ message: { content: [] } }] },
      { choices: [{ message: { content: "   " } }] },
    ]) {
      expect(() => extractResponseContent("openai", body)).toThrow(
        "Unexpected provider response: missing text content.",
      );
    }
  });

  it("joins Anthropic text blocks and ignores other block types", () => {
    const body = {
      content: [
        { type: "text", text: '{"a":' },
        { type: "tool_use", id: "tool-1" },
        { type: "text", text: "1}" },
      ],
    };
    expect(extractResponseContent("anthropic", body)).toBe('{"a":1}');
  });

  it("rejects missing or empty Anthropic content", () => {
    for (const body of [{}, { content: [] }, { content: [{ type: "tool_use" }] }]) {
      expect(() => extractResponseContent("anthropic", body)).toThrow(
        "Unexpected provider response: missing text content.",
      );
    }
  });

  it("reads single-object and array Gemini responses, ignoring thought and non-text parts", () => {
    const response = {
      candidates: [
        {
          content: {
            parts: [
              { text: "part-a" },
              { thought: true, text: "hidden reasoning" },
              { inlineData: { mimeType: "image/png", data: "x" } },
              { text: "part-b" },
            ],
          },
        },
      ],
    };
    expect(extractResponseContent("gemini", response)).toBe("part-apart-b");
    expect(
      extractResponseContent("gemini", [
        response,
        { candidates: [{ content: { parts: [{ text: "-c" }] } }] },
      ]),
    ).toBe("part-apart-b-c");
  });

  it("rejects missing or empty Gemini content", () => {
    for (const body of [
      {},
      { candidates: [] },
      { candidates: [{ content: { parts: [{ thought: true, text: "hidden" }] } }] },
      [],
    ]) {
      expect(() => extractResponseContent("gemini", body)).toThrow(
        "Unexpected provider response: missing text content.",
      );
    }
  });
});

describe("readSseContent (openai)", () => {
  it("joins string deltas split across chunk and line boundaries", async () => {
    const body = streamOf([
      'data: {"choices":[{"delta":{"role":"assistant"}}]}\r\n\r\n',
      'data: {"choices":[{"delta":{"content":"{\\"a\\":"}}]}\n\n',
      'data: {"choices":[{"delta":{"content":"1}"}}]}\n\ndata: [DO',
      "NE]\n\n",
    ]);
    await expect(readSseContent(body)).resolves.toBe('{"a":1}');
  });

  it("joins text parts of array content and ignores role-only deltas", async () => {
    const body = streamOf([
      'data: {"choices":[{"delta":{"role":"assistant"}}]}\n',
      'data: {"choices":[{"delta":{"content":[{"type":"text","text":"part-a"},{"type":"image_url","image_url":{"url":"x"}}]}}]}\n',
      'data: {"choices":[{"delta":{"content":[{"type":"text","text":"part-b"}]}}]}\n',
      "data: [DONE]\n",
    ]);
    await expect(readSseContent(body, "openai")).resolves.toBe("part-apart-b");
  });

  it("reads a final line without a trailing newline", async () => {
    const body = streamOf([
      'data: {"choices":[{"delta":{"content":"tail"}}]}\n',
      "data: [DONE]",
    ]);
    await expect(readSseContent(body)).resolves.toBe("tail");
  });

  it("throws a readable error for a malformed chunk", async () => {
    const body = streamOf(["data: {not json}\n"]);
    await expect(readSseContent(body)).rejects.toThrow(
      "Provider returned malformed stream chunk.",
    );
  });

  it("throws the provider message from an in-stream error event", async () => {
    const body = streamOf(['data: {"error":{"message":"quota exceeded"}}\n']);
    await expect(readSseContent(body)).rejects.toThrow("Provider stream error: quota exceeded");
  });

  it("falls back to unknown for an error event without a message", async () => {
    const body = streamOf(['data: {"error":{}}\n']);
    await expect(readSseContent(body)).rejects.toThrow("Provider stream error: unknown");
  });

  it("uses a plain-string error event as the message", async () => {
    const body = streamOf(['data: {"error":"plain failure"}\n']);
    await expect(readSseContent(body)).rejects.toThrow("Provider stream error: plain failure");
  });

  it("ignores a null error field", async () => {
    const body = streamOf([
      'data: {"error":null}\n',
      'data: {"choices":[{"delta":{"content":"ok"}}]}\n',
      "data: [DONE]\n",
    ]);
    await expect(readSseContent(body)).resolves.toBe("ok");
  });

  it("cancels the reader when [DONE] ends the stream early", async () => {
    const encoder = new TextEncoder();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode('data: {"choices":[{"delta":{"content":"ok"}}]}\n'),
        );
        controller.enqueue(encoder.encode("data: [DONE]\n"));
        // Not closed: only cancel() releases the stream.
      },
      cancel,
    });
    await expect(readSseContent(body)).resolves.toBe("ok");
    expect(cancel).toHaveBeenCalled();
  });

  it("rejects a stream with no text content", async () => {
    const body = streamOf([
      'data: {"choices":[{"delta":{"role":"assistant"}}]}\n',
      "data: [DONE]\n",
    ]);
    await expect(readSseContent(body)).rejects.toThrow(
      "Unexpected provider response: missing text content.",
    );
  });

  it("reports a read failure as an interrupted stream", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("connection lost"));
      },
    });
    await expect(readSseContent(body)).rejects.toThrow(
      "Provider stream interrupted: connection lost",
    );
  });
});

describe("readSseContent (anthropic)", () => {
  it("collects only text_delta content and stops on message_stop", async () => {
    const encoder = new TextEncoder();
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          encoder.encode(
            [
              "event: message_start",
              'data: {"type":"message_start","message":{}}',
              'data: {"type":"content_block_start","index":0}',
              'data: {"type":"ping"}',
              'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"hel"}}',
              'data: {"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{}"}}',
              'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"lo"}}',
              'data: {"type":"content_block_stop","index":0}',
              'data: {"type":"message_delta"}',
              'data: {"type":"message_stop"}',
              'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"late"}}',
            ].join("\r\n"),
          ),
        );
        // Not closed: message_stop must cancel the reader.
      },
      cancel,
    });
    await expect(readSseContent(body, "anthropic")).resolves.toBe("hello");
    expect(cancel).toHaveBeenCalled();
  });

  it("ends at EOF without message_stop and handles a final line without newline", async () => {
    const body = streamOf([
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}',
    ]);
    await expect(readSseContent(body, "anthropic")).resolves.toBe("hi");
  });

  it("throws an Anthropic-prefixed error for a malformed chunk", async () => {
    const body = streamOf(["data: {not json}\n"]);
    await expect(readSseContent(body, "anthropic")).rejects.toThrow(
      "Anthropic returned malformed stream chunk.",
    );
  });

  it("reports Anthropic error events and falls back to unknown without a message", async () => {
    const withMessage = streamOf([
      'data: {"type":"error","error":{"type":"overloaded_error","message":"overloaded"}}\n',
    ]);
    await expect(readSseContent(withMessage, "anthropic")).rejects.toThrow(
      "Anthropic stream error: overloaded",
    );
    const withoutMessage = streamOf(['data: {"type":"error","error":{}}\n']);
    await expect(readSseContent(withoutMessage, "anthropic")).rejects.toThrow(
      "Anthropic stream error: unknown",
    );
    const errorOnly = streamOf(['data: {"error":{"message":"boom"}}\n']);
    await expect(readSseContent(errorOnly, "anthropic")).rejects.toThrow(
      "Anthropic stream error: boom",
    );
  });

  it("ignores a null error field", async () => {
    const body = streamOf([
      'data: {"type":"content_block_delta","error":null,"delta":{"type":"text_delta","text":"ok"}}\n',
      'data: {"type":"message_stop"}\n',
    ]);
    await expect(readSseContent(body, "anthropic")).resolves.toBe("ok");
  });

  it("rejects a stream with no text content", async () => {
    const body = streamOf([
      'data: {"type":"message_start"}\n',
      'data: {"type":"message_stop"}\n',
    ]);
    await expect(readSseContent(body, "anthropic")).rejects.toThrow(
      "Unexpected provider response: missing text content.",
    );
  });

  it("reports a read failure as an Anthropic interrupted stream", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("connection lost"));
      },
    });
    await expect(readSseContent(body, "anthropic")).rejects.toThrow(
      "Anthropic stream interrupted: connection lost",
    );
  });
});

describe("readSseContent (gemini)", () => {
  it("collects candidate text near EOF, ignoring thought and non-text parts", async () => {
    const body = streamOf([
      'data: {"candidates":[{"content":{"parts":[{"text":"hel"}]}}]}\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"hidden","thought":true},{"inlineData":{"mimeType":"image/png","data":"x"}}]}}]}\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"lo"}]}}]}',
    ]);
    await expect(readSseContent(body, "gemini")).resolves.toBe("hello");
  });

  it("throws a Gemini-prefixed error for a malformed chunk", async () => {
    const body = streamOf(["data: {not json}\n"]);
    await expect(readSseContent(body, "gemini")).rejects.toThrow(
      "Gemini returned malformed stream chunk.",
    );
  });

  it("reports Gemini error objects, strings and unknown messages", async () => {
    const withMessage = streamOf(['data: {"error":{"message":"quota exceeded"}}\n']);
    await expect(readSseContent(withMessage, "gemini")).rejects.toThrow(
      "Gemini stream error: quota exceeded",
    );
    const withString = streamOf(['data: {"error":"plain failure"}\n']);
    await expect(readSseContent(withString, "gemini")).rejects.toThrow(
      "Gemini stream error: plain failure",
    );
    const withoutMessage = streamOf(['data: {"error":{}}\n']);
    await expect(readSseContent(withoutMessage, "gemini")).rejects.toThrow(
      "Gemini stream error: unknown",
    );
  });

  it("ignores a null error field", async () => {
    const body = streamOf([
      'data: {"error":null,"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}\n',
    ]);
    await expect(readSseContent(body, "gemini")).resolves.toBe("ok");
  });

  it("rejects a stream with no text content", async () => {
    const body = streamOf(['data: {"candidates":[]}\n']);
    await expect(readSseContent(body, "gemini")).rejects.toThrow(
      "Unexpected provider response: missing text content.",
    );
  });

  it("reports a read failure as a Gemini interrupted stream", async () => {
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new Error("connection lost"));
      },
    });
    await expect(readSseContent(body, "gemini")).rejects.toThrow(
      "Gemini stream interrupted: connection lost",
    );
  });
});

describe("requestAiProject", () => {
  it("posts to the OpenAI-compatible provider and returns the message content", async () => {
    const responseBody = { choices: [{ message: { content: '{"a":1}' } }] };
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const fetchImpl = async (url: string, init: RequestInit) => {
      seenUrl = url;
      seenInit = init;
      return new Response(JSON.stringify(responseBody), { status: 200 });
    };

    await expect(requestAiProject(settings, "make a theme", fetchImpl)).resolves.toBe('{"a":1}');
    expect(seenUrl).toBe("https://api.example.com/v1/chat/completions");
    expect(seenInit?.method).toBe("POST");
    expect(seenInit?.body).toBe(
      JSON.stringify({
        model: "test-model",
        messages: [{ role: "user", content: "make a theme" }],
        stream: true,
      }),
    );
    expect(seenInit?.signal).toBeInstanceOf(AbortSignal);
  });

  it("posts to Anthropic Messages and reads JSON content", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const fetchImpl = async (url: string, init: RequestInit) => {
      seenUrl = url;
      seenInit = init;
      return new Response(
        JSON.stringify({ content: [{ type: "text", text: '{"a":1}' }] }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };
    const anthropic: AiProviderSettings = {
      format: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude-3-5-sonnet-latest",
      apiKey: "ant-key",
    };
    await expect(requestAiProject(anthropic, "p", fetchImpl)).resolves.toBe('{"a":1}');
    expect(seenUrl).toBe("https://api.anthropic.com/v1/messages");
    expect(seenInit?.headers).toEqual({
      "Content-Type": "application/json",
      Accept: "text/event-stream, application/json",
      "User-Agent": "okameinko/0.1.0",
      "x-api-key": "ant-key",
      "anthropic-version": "2023-06-01",
    });
    expect(JSON.parse(seenInit?.body as string)).toEqual({
      model: "claude-3-5-sonnet-latest",
      max_tokens: 8192,
      messages: [{ role: "user", content: "p" }],
      stream: true,
    });
  });

  it("posts to Gemini and reads JSON content", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const fetchImpl = async (url: string, init: RequestInit) => {
      seenUrl = url;
      seenInit = init;
      return new Response(
        JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }] }),
        { status: 200 },
      );
    };
    const gemini: AiProviderSettings = {
      format: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-flash",
      apiKey: "gem-key",
    };
    await expect(requestAiProject(gemini, "p", fetchImpl)).resolves.toBe('{"a":1}');
    expect(seenUrl).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
    );
    expect(seenInit?.headers).toEqual({
      "Content-Type": "application/json",
      Accept: "text/event-stream, application/json",
      "User-Agent": "okameinko/0.1.0",
      "x-goog-api-key": "gem-key",
    });
    expect(JSON.parse(seenInit?.body as string)).toEqual({
      contents: [{ role: "user", parts: [{ text: "p" }] }],
    });
  });

  it("concatenates OpenAI array content", async () => {
    const fetchImpl = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: [
                  { type: "text", text: "part-a" },
                  { type: "text", text: "part-b" },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    await expect(requestAiProject(settings, "p", fetchImpl)).resolves.toBe("part-apart-b");
  });

  it("rejects incomplete settings before calling fetch for every format", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    for (const format of ["openai", "anthropic", "gemini"] as AiProviderFormat[]) {
      await expect(
        requestAiProject({ format, baseUrl: "", model: "m", apiKey: "k" }, "p", fetchImpl),
      ).rejects.toThrow("Fill in Base URL, Model and API key first.");
      await expect(
        requestAiProject({ format, baseUrl: "https://x", model: "  ", apiKey: "k" }, "p", fetchImpl),
      ).rejects.toThrow("Fill in Base URL, Model and API key first.");
      await expect(
        requestAiProject({ format, baseUrl: "https://x", model: "m", apiKey: " " }, "p", fetchImpl),
      ).rejects.toThrow("Fill in Base URL, Model and API key first.");
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reports HTTP errors with status and a body snippet", async () => {
    const fetchImpl = async () =>
      new Response("invalid api key", { status: 401, statusText: "Unauthorized" });
    await expect(requestAiProject(settings, "p", fetchImpl)).rejects.toThrow(
      /Provider returned HTTP 401 Unauthorized: invalid api key/,
    );
  });

  it("truncates a long error body", async () => {
    const long = "x".repeat(1000);
    const fetchImpl = async () => new Response(long, { status: 500 });
    const error = await failureOf(requestAiProject(settings, "p", fetchImpl));
    expect(error.message).toContain("Provider returned HTTP 500:");
    expect(error.message.length).toBeLessThan(400);
  });

  it("redacts the API key echoed in an HTTP error body", async () => {
    const fetchImpl = async () =>
      new Response("bad key test-key rejected", { status: 401, statusText: "Unauthorized" });
    const error = await failureOf(requestAiProject(settings, "p", fetchImpl));
    expect(error.message).toBe("Provider returned HTTP 401 Unauthorized: bad key [redacted] rejected");
    expect(error.message).not.toContain("test-key");
  });

  it("redacts a trimmed API key echoed in an HTTP error body", async () => {
    const anthropic: AiProviderSettings = {
      format: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude",
      apiKey: "  ant-key-123  ",
    };
    const fetchImpl = async () => new Response("invalid ant-key-123", { status: 403 });
    const error = await failureOf(requestAiProject(anthropic, "p", fetchImpl));
    expect(error.message).toContain("[redacted]");
    expect(error.message).not.toContain("ant-key-123");
  });

  it("redacts the API key from statusText and from a body crossing the truncation boundary", async () => {
    const fetchImpl = async () =>
      new Response(`${"x".repeat(297)}test-key${"y".repeat(50)}`, {
        status: 401,
        statusText: "bad test-key",
      });
    const error = await failureOf(requestAiProject(settings, "p", fetchImpl));
    expect(error.message).toContain("Provider returned HTTP 401 bad [redacted]:");
    expect(error.message).not.toContain("test-key");
    expect(error.message).not.toContain("tes");
    expect(error.message.length).toBeLessThan(400);
  });

  it("redacts JSON-escaped and URL-encoded key variants from HTTP error bodies", async () => {
    const key = 'sk-"q"\\s p/e';
    const custom: AiProviderSettings = { ...settings, apiKey: key };

    const jsonError = await failureOf(
      requestAiProject(
        custom,
        "p",
        async () => new Response(JSON.stringify({ error: `invalid ${key}` }), { status: 401 }),
      ),
    );
    expect(jsonError.message).toContain("[redacted]");
    expect(jsonError.message).not.toContain("sk-");

    const encoded = encodeURIComponent(key);
    const urlError = await failureOf(
      requestAiProject(
        custom,
        "p",
        async () => new Response(`bad ${encoded}`, { status: 401 }),
      ),
    );
    expect(urlError.message).toContain("[redacted]");
    expect(urlError.message).not.toContain(encoded.slice(0, 20));
  });

  it("redacts the API key from a non-JSON 2xx body", async () => {
    const fetchImpl = async () =>
      new Response("test-key is invalid", {
        status: 200,
        headers: { "content-type": "text/plain" },
      });
    const error = await failureOf(requestAiProject(settings, "p", fetchImpl));
    expect(error.message).toContain("Provider returned non-JSON response:");
    expect(error.message).toContain("[redacted]");
    expect(error.message).not.toContain("test-key");
  });

  it("does not leak any prefix of a long API key in a non-JSON 2xx error", async () => {
    const longKey = "sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456";
    const longSettings: AiProviderSettings = { ...settings, apiKey: longKey };
    const fetchImpl = async () =>
      new Response(`${longKey} is invalid`, {
        status: 200,
        headers: { "content-type": "text/plain" },
      });
    const error = await failureOf(requestAiProject(longSettings, "p", fetchImpl));
    expect(error.message).toContain("Provider returned non-JSON response:");
    expect(error.message).toContain("[redacted]");
    expect(error.message).not.toContain(longKey.slice(0, 8));
  });

  it("does not leak a long key crossing the truncation boundary of a non-JSON body", async () => {
    const longKey = "sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ123456";
    const longSettings: AiProviderSettings = { ...settings, apiKey: longKey };
    const fetchImpl = async () =>
      new Response(`${"x".repeat(297)}${longKey} tail`, { status: 200 });
    const error = await failureOf(requestAiProject(longSettings, "p", fetchImpl));
    expect(error.message).not.toContain(longKey.slice(0, 8));
    expect(error.message.length).toBeLessThan(400);
  });

  it("wraps and redacts a response.text() failure on a 2xx response", async () => {
    const fetchImpl = async () =>
      ({
        ok: true,
        status: 200,
        statusText: "",
        headers: new Headers(),
        text: async () => {
          throw new Error("body read failed for test-key");
        },
      }) as unknown as Response;
    const error = await failureOf(requestAiProject(settings, "p", fetchImpl));
    expect(error.message).toBe(
      "Request to the AI provider failed: body read failed for [redacted]",
    );
  });

  it("wraps and redacts a response.text() failure on a non-2xx response", async () => {
    const fetchImpl = async () =>
      ({
        ok: false,
        status: 500,
        statusText: "Server Error",
        headers: new Headers(),
        text: async () => {
          throw new Error("body read failed for test-key");
        },
      }) as unknown as Response;
    const error = await failureOf(requestAiProject(settings, "p", fetchImpl));
    expect(error.message).toBe(
      "Request to the AI provider failed: body read failed for [redacted]",
    );
  });

  it("redacts the API key from an in-stream error message", async () => {
    const fetchImpl = async () =>
      sseResponse(['data: {"error":{"message":"bad key test-key"}}\n']);
    const error = await failureOf(requestAiProject(settings, "p", fetchImpl));
    expect(error.message).toBe("Provider stream error: bad key [redacted]");
  });

  it("reports a fetch failure without leaking the API key", async () => {
    const fetchImpl = async () => {
      throw new Error("network down");
    };
    const error = await failureOf(requestAiProject(settings, "p", fetchImpl));
    expect(error.message).toContain("Request to the AI provider failed: network down");
    expect(error.message).not.toContain(settings.apiKey);
  });

  it("redacts the API key from a fetch failure message", async () => {
    const fetchImpl = async () => {
      throw new Error("proxy saw key test-key and failed");
    };
    const error = await failureOf(requestAiProject(settings, "p", fetchImpl));
    expect(error.message).toBe(
      "Request to the AI provider failed: proxy saw key [redacted] and failed",
    );
  });

  it("reports a non-JSON body", async () => {
    const fetchImpl = async () => new Response("not json", { status: 200 });
    await expect(requestAiProject(settings, "p", fetchImpl)).rejects.toThrow(
      "Provider returned non-JSON response:",
    );
  });

  it("uses a placeholder detail when an empty or whitespace 2xx body is not JSON", async () => {
    for (const body of ["", "   \n\t "]) {
      const fetchImpl = async () => new Response(body, { status: 200 });
      const error = await failureOf(requestAiProject(settings, "p", fetchImpl));
      expect(error.message).toBe(
        "Provider returned non-JSON response: (empty response body)",
      );
    }
  });

  it("rejects a response without choices", async () => {
    const fetchImpl = async () => new Response(JSON.stringify({}), { status: 200 });
    await expect(requestAiProject(settings, "p", fetchImpl)).rejects.toThrow(
      "Unexpected provider response: missing text content.",
    );
  });

  it("reads an Openai event-stream response through the SSE reader", async () => {
    const fetchImpl = async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":"hello"}}]}\n',
        "data: [DONE]\n",
      ]);
    await expect(requestAiProject(settings, "p", fetchImpl)).resolves.toBe("hello");
  });

  it("reads Anthropic and Gemini event-stream responses with their own protocols", async () => {
    const anthropic: AiProviderSettings = {
      format: "anthropic",
      baseUrl: "https://api.anthropic.com/v1",
      model: "claude",
      apiKey: "ant-key",
    };
    const anthropicFetch = async () =>
      sseResponse([
        'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\n',
        'data: {"type":"message_stop"}\n',
      ]);
    await expect(requestAiProject(anthropic, "p", anthropicFetch)).resolves.toBe("hi");

    const gemini: AiProviderSettings = {
      format: "gemini",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      model: "gemini-2.5-flash",
      apiKey: "gem-key",
    };
    const geminiFetch = async () =>
      sseResponse(['data: {"candidates":[{"content":{"parts":[{"text":"hi"}]}}]}\n']);
    await expect(requestAiProject(gemini, "p", geminiFetch)).resolves.toBe("hi");
  });

  it("detects an event-stream content type with a charset suffix", async () => {
    const fetchImpl = async () =>
      new Response(
        streamOf([
          'data: {"choices":[{"delta":{"content":"hi"}}]}\n',
          "data: [DONE]\n",
        ]),
        {
          status: 200,
          headers: { "content-type": "text/event-stream; charset=utf-8" },
        },
      );
    await expect(requestAiProject(settings, "p", fetchImpl)).resolves.toBe("hi");
  });

  it("detects an event-stream content type case-insensitively", async () => {
    const fetchImpl = async () =>
      new Response(
        streamOf([
          'data: {"choices":[{"delta":{"content":"hi"}}]}\n',
          "data: [DONE]\n",
        ]),
        {
          status: 200,
          headers: { "content-type": "TEXT/EVENT-STREAM; charset=UTF-8" },
        },
      );
    await expect(requestAiProject(settings, "p", fetchImpl)).resolves.toBe("hi");
  });

  it("reports a missing body for an event-stream response", async () => {
    const fetchImpl = async () =>
      new Response(null, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    await expect(requestAiProject(settings, "p", fetchImpl)).rejects.toThrow(
      "Provider returned no stream body.",
    );
  });

  it("falls back to JSON for an application/json response", async () => {
    const fetchImpl = async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "plain" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    await expect(requestAiProject(settings, "p", fetchImpl)).resolves.toBe("plain");
  });
});

describe("optional onText streaming callback", () => {
  it("notifies accumulated text for each non-empty delta in all three protocols", async () => {
    const openaiCalls: string[] = [];
    const openai = streamOf([
      'data: {"choices":[{"delta":{"role":"assistant"}}]}\n',
      'data: {"choices":[{"delta":{"content":"he"}}]}\n',
      'data: {"choices":[{"delta":{"content":""}}]}\n',
      'data: {"choices":[{"delta":{"content":"llo"}}]}\n',
      "data: [DONE]\n",
    ]);
    await expect(readSseContent(openai, "openai", (text) => openaiCalls.push(text))).resolves.toBe(
      "hello",
    );
    expect(openaiCalls).toEqual(["he", "hello"]);

    const anthropicCalls: string[] = [];
    const anthropic = streamOf([
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"a"}}\n',
      'data: {"type":"content_block_delta","delta":{"type":"input_json_delta","partial_json":"{}"}}\n',
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"b"}}\n',
      'data: {"type":"message_stop"}\n',
    ]);
    await expect(
      readSseContent(anthropic, "anthropic", (text) => anthropicCalls.push(text)),
    ).resolves.toBe("ab");
    expect(anthropicCalls).toEqual(["a", "ab"]);

    const geminiCalls: string[] = [];
    const gemini = streamOf([
      'data: {"candidates":[{"content":{"parts":[{"text":"x"}]}}]}\n',
      'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"hidden"}]}}]}\n',
      'data: {"candidates":[{"content":{"parts":[{"text":"y"}]}}]}\n',
    ]);
    await expect(readSseContent(gemini, "gemini", (text) => geminiCalls.push(text))).resolves.toBe(
      "xy",
    );
    expect(geminiCalls).toEqual(["x", "xy"]);
  });

  it("passes the same accumulated text from requestAiProject for SSE responses", async () => {
    const calls: string[] = [];
    const fetchImpl = async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":"{\\"a\\""}}]}\n',
        'data: {"choices":[{"delta":{"content":":1}"}}]}\n',
        "data: [DONE]\n",
      ]);
    await expect(
      requestAiProject(settings, "p", fetchImpl, (text) => calls.push(text)),
    ).resolves.toBe('{"a":1}');
    expect(calls).toEqual(['{"a"', '{"a":1}']);
  });

  it("calls onText at most once with the full text for non-streaming JSON responses", async () => {
    const calls: string[] = [];
    const fetchImpl = async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "full" } }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    await expect(
      requestAiProject(settings, "p", fetchImpl, (text) => calls.push(text)),
    ).resolves.toBe("full");
    expect(calls.length).toBeLessThanOrEqual(1);
    if (calls.length === 1) expect(calls[0]).toBe("full");
  });

  it("ignores onText exceptions without affecting the returned text or errors", async () => {
    const badCallback = () => {
      throw new Error(`callback bug with ${settings.apiKey}`);
    };
    const body = streamOf([
      'data: {"choices":[{"delta":{"content":"ok"}}]}\n',
      "data: [DONE]\n",
    ]);
    await expect(readSseContent(body, "openai", badCallback)).resolves.toBe("ok");

    const fetchImpl = async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":"fine"}}]}\n',
        "data: [DONE]\n",
      ]);
    await expect(requestAiProject(settings, "p", fetchImpl, badCallback)).resolves.toBe("fine");

    const errorFetch = async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":"partial"}}]}\n',
        'data: {"error":{"message":"bad key test-key"}}\n',
      ]);
    const error = await failureOf(requestAiProject(settings, "p", errorFetch, badCallback));
    expect(error.message).toBe("Provider stream error: bad key [redacted]");
    expect(error.message).not.toContain("test-key");
  });

  it("keeps partial text already reported when a stream fails, while rejecting and redacting", async () => {
    const calls: string[] = [];
    const fetchImpl = async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":"partial"}}]}\n',
        'data: {"error":{"message":"error with test-key"}}\n',
      ]);
    const error = await failureOf(
      requestAiProject(settings, "p", fetchImpl, (text) => calls.push(text)),
    );
    expect(calls).toEqual(["partial"]);
    expect(error.message).toBe("Provider stream error: error with [redacted]");
    expect(error.message).not.toContain("test-key");

    const malformedCalls: string[] = [];
    const malformed = streamOf([
      'data: {"choices":[{"delta":{"content":"before"}}]}\n',
      "data: {not json}\n",
    ]);
    await expect(
      readSseContent(malformed, "openai", (text) => malformedCalls.push(text)),
    ).rejects.toThrow("Provider returned malformed stream chunk.");
    expect(malformedCalls).toEqual(["before"]);
  });

  it("keeps legacy readSseContent and requestAiProject calls working without onText", async () => {
    const body = streamOf([
      'data: {"choices":[{"delta":{"content":"legacy"}}]}\n',
      "data: [DONE]\n",
    ]);
    await expect(readSseContent(body)).resolves.toBe("legacy");
    const fetchImpl = async () =>
      sseResponse(['data: {"choices":[{"delta":{"content":"legacy"}}]}\n', "data: [DONE]\n"]);
    await expect(requestAiProject(settings, "p", fetchImpl)).resolves.toBe("legacy");
  });
});
