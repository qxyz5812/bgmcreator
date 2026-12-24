import { describe, expect, it } from "vitest";

import {
  THEME_STORAGE_KEY,
  applyTheme,
  isTheme,
  loadTheme,
  saveTheme,
  type ThemeStorage,
} from "./theme";

function memoryStorage(initial?: Record<string, string>): ThemeStorage & {
  data: Map<string, string>;
} {
  const data = new Map(Object.entries(initial ?? {}));
  return {
    data,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
  };
}

const throwingStorage: ThemeStorage = {
  getItem: () => {
    throw new Error("storage unavailable");
  },
  setItem: () => {
    throw new Error("storage full");
  },
};

describe("loadTheme", () => {
  it("defaults to dark when nothing is stored", () => {
    expect(loadTheme(memoryStorage())).toBe("dark");
  });

  it("falls back to dark for invalid stored values", () => {
    expect(loadTheme(memoryStorage({ [THEME_STORAGE_KEY]: "solarized" }))).toBe("dark");
    expect(loadTheme(memoryStorage({ [THEME_STORAGE_KEY]: "" }))).toBe("dark");
  });

  it("returns dark when storage throws", () => {
    expect(loadTheme(throwingStorage)).toBe("dark");
  });

  it("reads both supported themes", () => {
    expect(loadTheme(memoryStorage({ [THEME_STORAGE_KEY]: "dark" }))).toBe("dark");
    expect(loadTheme(memoryStorage({ [THEME_STORAGE_KEY]: "light" }))).toBe("light");
  });
});

describe("saveTheme", () => {
  it("round-trips through storage", () => {
    const storage = memoryStorage();
    saveTheme("light", storage);
    expect(storage.data.get(THEME_STORAGE_KEY)).toBe("light");
    expect(loadTheme(storage)).toBe("light");
    saveTheme("dark", storage);
    expect(loadTheme(storage)).toBe("dark");
  });

  it("does not throw when storage is unavailable", () => {
    expect(() => saveTheme("light", throwingStorage)).not.toThrow();
  });
});

describe("isTheme", () => {
  it("accepts only dark and light", () => {
    expect(isTheme("dark")).toBe(true);
    expect(isTheme("light")).toBe(true);
    expect(isTheme("solarized")).toBe(false);
    expect(isTheme("")).toBe(false);
    expect(isTheme(null)).toBe(false);
    expect(isTheme(undefined)).toBe(false);
  });
});

describe("applyTheme", () => {
  it("writes the theme onto the root dataset", () => {
    const root = { dataset: {} as Record<string, string | undefined> };
    applyTheme("light", root);
    expect(root.dataset.theme).toBe("light");
    applyTheme("dark", root);
    expect(root.dataset.theme).toBe("dark");
  });
});
