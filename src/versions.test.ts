import { describe, expect, it } from "vitest";

import {
  VERSIONS_KEY,
  addVersion,
  listVersions,
  removeVersion,
  type ProjectVersion,
} from "./versions";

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

function version(id: string, savedAt: string): ProjectVersion {
  return { id, saved_at: savedAt, title: id, json: `{"id":"${id}"}` };
}

const thrownStorage: Storage = {
  getItem: () => {
    throw new Error("storage unavailable");
  },
  setItem: () => {
    throw new Error("storage full");
  },
  removeItem: () => {},
  clear: () => {},
  key: () => null,
  length: 0,
} as Storage;

describe("listVersions", () => {
  it("returns [] for empty storage", () => {
    expect(listVersions(memoryStorage())).toEqual([]);
  });

  it("returns [] for bad JSON and non-array payloads", () => {
    expect(listVersions(memoryStorage({ [VERSIONS_KEY]: "not json" }))).toEqual([]);
    expect(listVersions(memoryStorage({ [VERSIONS_KEY]: '{"id":"x"}' }))).toEqual([]);
    expect(listVersions(memoryStorage({ [VERSIONS_KEY]: "null" }))).toEqual([]);
  });

  it("skips bad entries and sorts newest first", () => {
    const stored = JSON.stringify([
      version("old", "2026-12-01T00:00:00.000Z"),
      { id: "bad", saved_at: 42 },
      "nope",
      version("new", "2026-12-03T00:00:00.000Z"),
      version("mid", "2026-12-02T00:00:00.000Z"),
      null,
    ]);
    expect(listVersions(memoryStorage({ [VERSIONS_KEY]: stored })).map((item) => item.id)).toEqual(
      ["new", "mid", "old"],
    );
  });

  it("returns [] instead of throwing when storage is unavailable", () => {
    expect(listVersions(thrownStorage)).toEqual([]);
  });
});

describe("addVersion", () => {
  it("inserts at the front and writes back readable data", () => {
    const storage = memoryStorage();
    addVersion(storage, version("a", "2026-12-01T00:00:00.000Z"));
    const list = addVersion(storage, version("b", "2026-12-02T00:00:00.000Z"));
    expect(list.map((item) => item.id)).toEqual(["b", "a"]);
    expect(listVersions(storage).map((item) => item.id)).toEqual(["b", "a"]);
  });

  it("trims the oldest entries past the limit", () => {
    const storage = memoryStorage();
    addVersion(storage, version("a", "2026-12-01T00:00:00.000Z"));
    addVersion(storage, version("b", "2026-12-02T00:00:00.000Z"));
    const list = addVersion(storage, version("c", "2026-12-03T00:00:00.000Z"), 2);
    expect(list.map((item) => item.id)).toEqual(["c", "b"]);
    expect(listVersions(storage).map((item) => item.id)).toEqual(["c", "b"]);
  });

  it("replaces an entry with the same id instead of duplicating it", () => {
    const storage = memoryStorage();
    addVersion(storage, version("a", "2026-12-01T00:00:00.000Z"));
    addVersion(storage, { ...version("a", "2026-12-02T00:00:00.000Z"), title: "updated" });
    const list = listVersions(storage);
    expect(list).toHaveLength(1);
    expect(list[0].title).toBe("updated");
  });

  it("returns the current list when the write fails", () => {
    const list = addVersion(thrownStorage, version("a", "2026-12-01T00:00:00.000Z"));
    expect(list.map((item) => item.id)).toEqual(["a"]);
  });
});

describe("removeVersion", () => {
  it("removes one entry and persists the rest", () => {
    const storage = memoryStorage();
    addVersion(storage, version("a", "2026-12-01T00:00:00.000Z"));
    addVersion(storage, version("b", "2026-12-02T00:00:00.000Z"));
    expect(removeVersion(storage, "a").map((item) => item.id)).toEqual(["b"]);
    expect(listVersions(storage).map((item) => item.id)).toEqual(["b"]);
  });

  it("is a no-op for a missing id", () => {
    const storage = memoryStorage();
    addVersion(storage, version("a", "2026-12-01T00:00:00.000Z"));
    expect(removeVersion(storage, "nope").map((item) => item.id)).toEqual(["a"]);
  });

  it("does not throw when the write fails", () => {
    expect(removeVersion(thrownStorage, "a")).toEqual([]);
  });
});
