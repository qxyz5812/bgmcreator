import type { SoundSourceList, SoundSourceSummary } from "../tauri";
import { retainSelectedSourceIds, selectableSoundSources } from "./sourceCatalog";

export type SoundSourceSnapshot = {
  sources: SoundSourceSummary[];
  selectedSourceIds: string[];
};

export function emptySoundSourceSnapshot(): SoundSourceSnapshot {
  return { sources: [], selectedSourceIds: [] };
}

export function requestSoundSourceRefresh(
  desktop: boolean,
  active: boolean,
  load: () => Promise<SoundSourceList>,
): Promise<SoundSourceList> | null {
  return desktop && active ? load() : null;
}

export function createSoundSourceRefreshSequence() {
  let current = 0;
  return {
    begin() {
      current += 1;
      return current;
    },
    isCurrent(requestId: number) {
      return requestId === current;
    },
    invalidate(requestId: number) {
      if (requestId === current) current += 1;
    },
  };
}

type RefreshSequence = ReturnType<typeof createSoundSourceRefreshSequence>;

export function applySoundSourceRefresh(
  snapshot: SoundSourceSnapshot,
  requestId: number,
  sequence: RefreshSequence,
  availableSources: readonly SoundSourceSummary[],
): SoundSourceSnapshot {
  if (!sequence.isCurrent(requestId)) return snapshot;
  const sources = selectableSoundSources(availableSources);
  return {
    sources,
    selectedSourceIds: retainSelectedSourceIds(snapshot.selectedSourceIds, sources),
  };
}

export function clearSoundSourceRefresh(
  snapshot: SoundSourceSnapshot,
  requestId: number,
  sequence: RefreshSequence,
): SoundSourceSnapshot {
  return sequence.isCurrent(requestId) ? emptySoundSourceSnapshot() : snapshot;
}

export async function updateSoundSourceSnapshotFromRefresh(
  refresh: Promise<SoundSourceList>,
  requestId: number,
  sequence: RefreshSequence,
  updateSnapshot: (update: (snapshot: SoundSourceSnapshot) => SoundSourceSnapshot) => void,
): Promise<"success" | "failure" | "stale"> {
  try {
    const list = await refresh;
    if (!sequence.isCurrent(requestId)) return "stale";
    updateSnapshot((snapshot) =>
      applySoundSourceRefresh(snapshot, requestId, sequence, list.sources),
    );
    return "success";
  } catch {
    if (!sequence.isCurrent(requestId)) return "stale";
    updateSnapshot((snapshot) => clearSoundSourceRefresh(snapshot, requestId, sequence));
    return "failure";
  }
}
