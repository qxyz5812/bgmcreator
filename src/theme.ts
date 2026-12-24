export type Theme = "dark" | "light";

export const THEMES: readonly Theme[] = ["dark", "light"];
export const THEME_STORAGE_KEY = "okameinko.ui.theme";

export type ThemeStorage = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
};

function defaultStorage(): ThemeStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function isTheme(value: unknown): value is Theme {
  return value === "dark" || value === "light";
}

export function loadTheme(storage: ThemeStorage | null = defaultStorage()): Theme {
  try {
    const value = storage?.getItem(THEME_STORAGE_KEY) ?? null;
    return isTheme(value) ? value : "dark";
  } catch {
    return "dark";
  }
}

export function saveTheme(theme: Theme, storage: ThemeStorage | null = defaultStorage()): void {
  try {
    storage?.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage may be unavailable (private mode, quota); keep the in-memory choice.
  }
}

export function applyTheme(
  theme: Theme,
  root: { dataset: Record<string, string | undefined> } | null =
    typeof document === "undefined" ? null : document.documentElement,
): void {
  if (root) root.dataset.theme = theme;
}
