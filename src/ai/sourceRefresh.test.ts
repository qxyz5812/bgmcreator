import { describe, expect, it, vi } from "vitest";

import type { SoundSourceList, SoundSourceSummary } from "../tauri";
import {
  createSoundSourceRefreshSequence,
  emptySoundSourceSnapshot,
  requestSoundSourceRefresh,
  updateSoundSourceSnapshotFromRefresh,
  type SoundSourceSnapshot,
} from "./sourceRefresh";

function source(id: string): SoundSourceSummary {
  return {
    id,
    name: id,
    version: "1.0.0",
    builtin: false,
    type: "sf2",
    license_name: "Unknown",
    license_url: "",
    license_attribution: "",
    commercial_use: "unknown",
    tags: [],
    default_preset: "default",
    import_group: "",
    presets: [{ id: "default", name: "Default", tags: [] }],
  };
}

function soundSourceList(sources: SoundSourceSummary[]): SoundSourceList {
  return { directory: "", sources, issues: [] };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

describe("AI Create source refresh lifecycle", () => {
  it("does not call the source loader in browser mode or while inactive", async () => {
    const load = vi.fn(async () => soundSourceList([source("source")]));
    expect(requestSoundSourceRefresh(false, true, load)).toBeNull();
    expect(requestSoundSourceRefresh(true, false, load)).toBeNull();
    expect(load).not.toHaveBeenCalled();

    const refresh = requestSoundSourceRefresh(true, true, load);
    if (!refresh) throw new Error("desktop active refresh should call the loader");
    await refresh;
    expect(load).toHaveBeenCalledOnce();
  });

  it("retains the successful snapshot while refresh is pending and prunes removed manual ids on success", async () => {
    let snapshot: SoundSourceSnapshot = {
      sources: [source("keep"), source("removed")],
      selectedSourceIds: ["keep", "removed"],
    };
    const sequence = createSoundSourceRefreshSequence();
    const requestId = sequence.begin();
    const pending = deferred<SoundSourceList>();
    const updateSnapshot = (update: (current: SoundSourceSnapshot) => SoundSourceSnapshot) => {
      snapshot = update(snapshot);
    };
    const settled = updateSoundSourceSnapshotFromRefresh(
      pending.promise,
      requestId,
      sequence,
      updateSnapshot,
    );

    expect(snapshot.sources.map(({ id }) => id)).toEqual(["keep", "removed"]);
    expect(snapshot.selectedSourceIds).toEqual(["keep", "removed"]);

    pending.resolve(soundSourceList([source("added"), source("keep")]));
    expect(await settled).toBe("success");
    expect(snapshot.sources.map(({ id }) => id)).toEqual(["added", "keep"]);
    expect(snapshot.selectedSourceIds).toEqual(["keep"]);
  });

  it("ignores a response after the tab cleanup invalidates its request", async () => {
    let snapshot: SoundSourceSnapshot = {
      sources: [source("previous")],
      selectedSourceIds: ["previous"],
    };
    const sequence = createSoundSourceRefreshSequence();
    const requestId = sequence.begin();
    const pending = deferred<SoundSourceList>();
    const settled = updateSoundSourceSnapshotFromRefresh(
      pending.promise,
      requestId,
      sequence,
      (update) => {
        snapshot = update(snapshot);
      },
    );
    sequence.invalidate(requestId);
    pending.resolve(soundSourceList([source("stale")]));

    expect(await settled).toBe("stale");
    expect(snapshot.sources.map(({ id }) => id)).toEqual(["previous"]);
  });

  it("ignores out-of-order results and clears the snapshot on a current request failure", async () => {
    let snapshot: SoundSourceSnapshot = {
      sources: [source("previous")],
      selectedSourceIds: ["previous"],
    };
    const sequence = createSoundSourceRefreshSequence();
    const updateSnapshot = (update: (current: SoundSourceSnapshot) => SoundSourceSnapshot) => {
      snapshot = update(snapshot);
    };
    const stalePending = deferred<SoundSourceList>();
    const staleRequestId = sequence.begin();
    const staleResult = updateSoundSourceSnapshotFromRefresh(
      stalePending.promise,
      staleRequestId,
      sequence,
      updateSnapshot,
    );

    const latestPending = deferred<SoundSourceList>();
    const latestRequestId = sequence.begin();
    const latestResult = updateSoundSourceSnapshotFromRefresh(
      latestPending.promise,
      latestRequestId,
      sequence,
      updateSnapshot,
    );
    latestPending.resolve(soundSourceList([source("latest")]));
    expect(await latestResult).toBe("success");
    expect(snapshot.sources.map(({ id }) => id)).toEqual(["latest"]);

    stalePending.resolve(soundSourceList([source("stale")]));
    expect(await staleResult).toBe("stale");
    expect(snapshot.sources.map(({ id }) => id)).toEqual(["latest"]);

    const failedRequestId = sequence.begin();
    const failedResult = await updateSoundSourceSnapshotFromRefresh(
      Promise.reject(new Error("IPC failed")),
      failedRequestId,
      sequence,
      updateSnapshot,
    );
    expect(failedResult).toBe("failure");
    expect(snapshot).toEqual(emptySoundSourceSnapshot());
  });
});
