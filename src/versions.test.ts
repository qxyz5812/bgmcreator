import { describe, expect, it } from "vitest";

import {
  LEGACY_VERSIONS_KEY,
  VERSIONS_KEY,
  addVersion,
  listVersions,
  removeVersion,
  renameVersion,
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

  it("prefers the new key over the legacy key", () => {
    const legacy = JSON.stringify([version("old", "2026-12-01T00:00:00.000Z")]);
    const current = JSON.stringify([version("new", "2026-12-02T00:00:00.000Z")]);
    const storage = memoryStorage({
      [VERSIONS_KEY]: current,
      [LEGACY_VERSIONS_KEY]: legacy,
    });
    expect(listVersions(storage).map((item) => item.id)).toEqual(["new"]);
  });

  it("falls back to the legacy key when the new key is missing", () => {
    const legacy = JSON.stringify([version("old", "2026-12-01T00:00:00.000Z")]);
    expect(listVersions(memoryStorage({ [LEGACY_VERSIONS_KEY]: legacy }))[0].id).toBe("old");
  });

  it("does not fall back when the new key exists with invalid JSON", () => {
    const legacy = JSON.stringify([version("old", "2026-12-01T00:00:00.000Z")]);
    const storage = memoryStorage({
      [VERSIONS_KEY]: "not json",
      [LEGACY_VERSIONS_KEY]: legacy,
    });
    expect(listVersions(storage)).toEqual([]);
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

  it("writes the new key and keeps the legacy key", () => {
    const legacy = JSON.stringify([version("old", "2026-12-01T00:00:00.000Z")]);
    const storage = memoryStorage({ [LEGACY_VERSIONS_KEY]: legacy });
    addVersion(storage, version("new", "2026-12-02T00:00:00.000Z"));
    expect(
      JSON.parse(storage.getItem(VERSIONS_KEY) ?? "[]").map(
        (item: ProjectVersion) => item.id,
      ),
    ).toEqual(["new", "old"]);
    expect(storage.getItem(LEGACY_VERSIONS_KEY)).toBe(legacy);
  });
});

describe("renameVersion", () => {
  it("renames one entry, trims the title and keeps the other fields and order", () => {
    const storage = memoryStorage();
    addVersion(storage, version("a", "2026-12-01T00:00:00.000Z"));
    addVersion(storage, {
      ...version("b", "2026-12-02T00:00:00.000Z"),
      json: '{"id":"b","keep":true}',
    });
    const renamed = renameVersion(storage, "a", "  New title  ");
    expect(renamed.map((item) => item.id)).toEqual(["b", "a"]);
    expect(renamed[1]).toEqual({
      ...version("a", "2026-12-01T00:00:00.000Z"),
      title: "New title",
    });
    expect(renamed[0]).toEqual({
      ...version("b", "2026-12-02T00:00:00.000Z"),
      json: '{"id":"b","keep":true}',
    });
    expect(listVersions(storage)).toEqual(renamed);
  });

  it("is a no-op for a blank title", () => {
    const storage = memoryStorage();
    addVersion(storage, version("a", "2026-12-01T00:00:00.000Z"));
    expect(renameVersion(storage, "a", "   ").map((item) => item.title)).toEqual(["a"]);
    expect(renameVersion(storage, "a", "").map((item) => item.title)).toEqual(["a"]);
    expect(listVersions(storage).map((item) => item.title)).toEqual(["a"]);
  });

  it("is a no-op for a missing id", () => {
    const storage = memoryStorage();
    addVersion(storage, version("a", "2026-12-01T00:00:00.000Z"));
    expect(renameVersion(storage, "nope", "New").map((item) => item.title)).toEqual(["a"]);
    expect(listVersions(storage).map((item) => item.title)).toEqual(["a"]);
  });

  it("returns the updated list when the write fails", () => {
    const storage = memoryStorage();
    addVersion(storage, version("a", "2026-12-01T00:00:00.000Z"));
    storage.setItem = () => {
      throw new Error("storage full");
    };
    expect(renameVersion(storage, "a", "Renamed").map((item) => item.title)).toEqual([
      "Renamed",
    ]);
  });

  it("does not throw when storage is unavailable", () => {
    expect(renameVersion(thrownStorage, "a", "Renamed")).toEqual([]);
  });

  it("writes the new key and keeps the legacy key", () => {
    const legacy = JSON.stringify([version("a", "2026-12-01T00:00:00.000Z")]);
    const storage = memoryStorage({ [LEGACY_VERSIONS_KEY]: legacy });
    expect(renameVersion(storage, "a", "Renamed").map((item) => item.title)).toEqual([
      "Renamed",
    ]);
    expect(
      JSON.parse(storage.getItem(VERSIONS_KEY) ?? "[]").map(
        (item: ProjectVersion) => item.title,
      ),
    ).toEqual(["Renamed"]);
    expect(storage.getItem(LEGACY_VERSIONS_KEY)).toBe(legacy);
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

  it("writes the new key and keeps the legacy key", () => {
    const legacy = JSON.stringify([
      version("a", "2026-12-01T00:00:00.000Z"),
      version("b", "2026-12-02T00:00:00.000Z"),
    ]);
    const storage = memoryStorage({ [LEGACY_VERSIONS_KEY]: legacy });
    expect(removeVersion(storage, "a").map((item) => item.id)).toEqual(["b"]);
    expect(
      JSON.parse(storage.getItem(VERSIONS_KEY) ?? "[]").map(
        (item: ProjectVersion) => item.id,
      ),
    ).toEqual(["b"]);
    expect(storage.getItem(LEGACY_VERSIONS_KEY)).toBe(legacy);
  });
});
