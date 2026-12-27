/** One manually saved snapshot of the project text. */
export type ProjectVersion = {
  id: string;
  saved_at: string;
  title: string;
  json: string;
};

export const VERSIONS_KEY = "okameinko.versions";
export const LEGACY_VERSIONS_KEY = "bgm-tools.versions";
export const VERSION_LIMIT = 20;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isVersion(value: unknown): value is ProjectVersion {
  return (
    isRecord(value) &&
    typeof value["id"] === "string" &&
    typeof value["saved_at"] === "string" &&
    typeof value["title"] === "string" &&
    typeof value["json"] === "string"
  );
}

/** Newest first; ties keep their stored order. */
function newestFirst(versions: ProjectVersion[]): ProjectVersion[] {
  return versions.sort((a, b) =>
    a.saved_at < b.saved_at ? 1 : a.saved_at > b.saved_at ? -1 : 0,
  );
}

/**
 * Read saved versions. A missing/unavailable storage, bad JSON, a non-array payload
 * or a bad entry never throws: bad entries are skipped.
 */
export function listVersions(storage?: Storage): ProjectVersion[] {
  try {
    const store = storage ?? window.localStorage;
    const raw =
      store.getItem(VERSIONS_KEY) ?? store.getItem(LEGACY_VERSIONS_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return newestFirst(parsed.filter(isVersion));
  } catch {
    return [];
  }
}

/**
 * Insert `version` at the front, drop the oldest past `limit`, and write back.
 * Same id is replaced, not duplicated; a failed write only loses persistence.
 */
export function addVersion(
  storage: Storage | undefined,
  version: ProjectVersion,
  limit = VERSION_LIMIT,
): ProjectVersion[] {
  const next = [version, ...listVersions(storage).filter((item) => item.id !== version.id)].slice(
    0,
    Math.max(0, limit),
  );
  try {
    (storage ?? window.localStorage).setItem(VERSIONS_KEY, JSON.stringify(next));
  } catch {
    // Storage can be unavailable or full; the in-memory list still works.
  }
  return next;
}

/**
 * Rename one version; a blank title or missing id is a no-op and a failed write
 * does not throw. Other fields and the list order are kept.
 */
export function renameVersion(
  storage: Storage | undefined,
  id: string,
  title: string,
): ProjectVersion[] {
  const trimmed = title.trim();
  const current = listVersions(storage);
  if (trimmed === "" || !current.some((item) => item.id === id)) return current;
  const next = current.map((item) =>
    item.id === id ? { ...item, title: trimmed } : item,
  );
  try {
    (storage ?? window.localStorage).setItem(VERSIONS_KEY, JSON.stringify(next));
  } catch {
    // Best effort: the UI list already reflects the rename.
  }
  return next;
}

/** Remove one version; a missing id is a no-op and a failed write does not throw. */
export function removeVersion(
  storage: Storage | undefined,
  id: string,
): ProjectVersion[] {
  const current = listVersions(storage);
  const next = current.filter((item) => item.id !== id);
  if (next.length === current.length) return current;
  try {
    (storage ?? window.localStorage).setItem(VERSIONS_KEY, JSON.stringify(next));
  } catch {
    // Best effort: the UI list already reflects the removal.
  }
  return next;
}
