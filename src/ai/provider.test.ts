import { describe, expect, it, vi } from "vitest";

import {
  DEFAULT_PROVIDER,
  buildChatRequest,
  chatCompletionsUrl,
  extractMessageContent,
  loadProviderSettings,
  readSseContent,
  requestAiProject,
  saveProviderSettings,
  type AiProviderSettings,
} from "./provider";

const STORAGE_KEY = "bgm-tools.ai.provider";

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
  it("returns defaults for empty storage", () => {
    expect(loadProviderSettings(memoryStorage())).toEqual(DEFAULT_PROVIDER);
    expect(DEFAULT_PROVIDER).toEqual({
      baseUrl: "https://api.openai.com/v1",
      model: "",
      apiKey: "",
    });
  });

  it("returns defaults for broken JSON", () => {
    expect(loadProviderSettings(memoryStorage({ [STORAGE_KEY]: "{not json" }))).toEqual(
      DEFAULT_PROVIDER,
    );
    expect(loadProviderSettings(memoryStorage({ [STORAGE_KEY]: "null" }))).toEqual(
      DEFAULT_PROVIDER,
    );
  });

  it("merges valid fields and falls back per invalid field", () => {
    const raw = JSON.stringify({ baseUrl: 42, model: "m", apiKey: true });
    expect(loadProviderSettings(memoryStorage({ [STORAGE_KEY]: raw }))).toEqual({
      baseUrl: DEFAULT_PROVIDER.baseUrl,
      model: "m",
      apiKey: DEFAULT_PROVIDER.apiKey,
    });
  });

  it("falls back for missing fields", () => {
    expect(
      loadProviderSettings(memoryStorage({ [STORAGE_KEY]: JSON.stringify({ model: "m" }) })),
    ).toEqual({ ...DEFAULT_PROVIDER, model: "m" });
  });

  it("survives a storage that throws on access", () => {
    const storage = {
      getItem: () => {
        throw new Error("denied");
      },
    } as unknown as Storage;
    expect(loadProviderSettings(storage)).toEqual(DEFAULT_PROVIDER);
  });

  it("round-trips through save and load", () => {
    const storage = memoryStorage();
    saveProviderSettings(settings, storage);
    expect(loadProviderSettings(storage)).toEqual(settings);
  });

  it("swallows a storage that throws on write", () => {
    const storage = {
      setItem: () => {
        throw new Error("quota");
      },
    } as unknown as Storage;
    expect(() => saveProviderSettings(settings, storage)).not.toThrow();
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
  it("builds a POST with auth and a single user message", () => {
    const { url, init } = buildChatRequest(settings, "make a theme");
    expect(url).toBe("https://api.example.com/v1/chat/completions");
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      "Content-Type": "application/json",
      Accept: "text/event-stream, application/json",
      Authorization: "Bearer test-key",
      "User-Agent": "bgm-tools/0.1.0",
    });
    expect(init.headers).toMatchObject({ "User-Agent": "bgm-tools/0.1.0" });
    expect(JSON.parse(init.body as string)).toEqual({
      model: "test-model",
      messages: [{ role: "user", content: "make a theme" }],
      stream: true,
    });
  });
});

describe("extractMessageContent", () => {
  it("reads string content", () => {
    const body = { choices: [{ message: { content: '{"a":1}' } }] };
    expect(extractMessageContent(body)).toBe('{"a":1}');
  });

  it("joins text parts of array content", () => {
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
    expect(extractMessageContent(body)).toBe('{"a":1}');
  });

  it("rejects missing or empty content", () => {
    expect(() => extractMessageContent({})).toThrow(
      "Unexpected provider response: missing text content.",
    );
    expect(() => extractMessageContent({ choices: [] })).toThrow(
      "Unexpected provider response: missing text content.",
    );
    expect(() => extractMessageContent({ choices: [{ message: {} }] })).toThrow(
      "Unexpected provider response: missing text content.",
    );
    expect(() =>
      extractMessageContent({ choices: [{ message: { content: [] } }] }),
    ).toThrow("Unexpected provider response: missing text content.");
    expect(() =>
      extractMessageContent({ choices: [{ message: { content: "   " } }] }),
    ).toThrow("Unexpected provider response: missing text content.");
  });
});

describe("readSseContent", () => {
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
    await expect(readSseContent(body)).resolves.toBe("part-apart-b");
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

describe("requestAiProject", () => {
  it("posts to the provider and returns the message content", async () => {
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

  it("concatenates array content", async () => {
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

  it("rejects empty settings before calling fetch", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    await expect(
      requestAiProject({ baseUrl: "", model: "", apiKey: "" }, "p", fetchImpl),
    ).rejects.toThrow("Fill in Base URL, Model and API key first.");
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

  it("reports a fetch failure without leaking the API key", async () => {
    const fetchImpl = async () => {
      throw new Error("network down");
    };
    const error = await failureOf(requestAiProject(settings, "p", fetchImpl));
    expect(error.message).toContain("Request to the AI provider failed: network down");
    expect(error.message).not.toContain(settings.apiKey);
  });

  it("reports a non-JSON body", async () => {
    const fetchImpl = async () => new Response("not json", { status: 200 });
    await expect(requestAiProject(settings, "p", fetchImpl)).rejects.toThrow(
      "Provider returned non-JSON response:",
    );
  });

  it("rejects a response without choices", async () => {
    const fetchImpl = async () => new Response(JSON.stringify({}), { status: 200 });
    await expect(requestAiProject(settings, "p", fetchImpl)).rejects.toThrow(
      "Unexpected provider response: missing text content.",
    );
  });

  it("reads an event-stream response through the SSE reader", async () => {
    const fetchImpl = async () =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":"hello"}}]}\n',
        "data: [DONE]\n",
      ]);
    await expect(requestAiProject(settings, "p", fetchImpl)).resolves.toBe("hello");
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
