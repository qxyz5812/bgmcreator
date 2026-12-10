import { describe, expect, it } from "vitest";

import { createHistory, HISTORY_LIMIT, record, redo, undo } from "./history";

describe("createHistory", () => {
  it("starts with the initial text and empty stacks", () => {
    expect(createHistory("a")).toEqual({ present: "a", past: [], future: [] });
  });
});

describe("record", () => {
  it("pushes the previous text onto past and updates present", () => {
    const history = record(createHistory("a"), "b");
    expect(history).toEqual({ present: "b", past: ["a"], future: [] });
  });

  it("is a no-op for identical text", () => {
    const history = record(createHistory("a"), "b");
    expect(record(history, "b")).toBe(history);
  });

  it("trims the oldest entries past the default limit", () => {
    let history = createHistory("0");
    for (let i = 1; i <= HISTORY_LIMIT + 5; i += 1) {
      history = record(history, String(i));
    }
    expect(history.past).toHaveLength(HISTORY_LIMIT);
    expect(history.past[0]).toBe("5");
    expect(history.present).toBe(String(HISTORY_LIMIT + 5));
  });

  it("honors a custom limit", () => {
    let history = createHistory("a");
    history = record(history, "b", 2);
    history = record(history, "c", 2);
    history = record(history, "d", 2);
    expect(history.past).toEqual(["b", "c"]);
  });

  it("clears redo after an edit following undo", () => {
    let history = record(record(createHistory("a"), "b"), "c");
    history = undo(history);
    history = record(history, "d");
    expect(history.present).toBe("d");
    expect(history.future).toEqual([]);
  });
});

describe("undo / redo", () => {
  it("walks back and forward through several states", () => {
    const created = record(record(record(createHistory("a"), "b"), "c"), "d");
    const undone = undo(undo(created));
    expect(undone.present).toBe("b");
    expect(undone.past).toEqual(["a"]);
    expect(undone.future).toEqual(["c", "d"]);

    const redone = redo(redo(undone));
    expect(redone).toEqual(created);
  });

  it("returns the same history at the boundaries without throwing", () => {
    const initial = createHistory("a");
    expect(undo(initial)).toBe(initial);
    expect(redo(initial)).toBe(initial);
  });

  it("never mutates its input", () => {
    const history = Object.freeze({
      present: "b",
      past: Object.freeze(["a"]) as readonly string[],
      future: Object.freeze(["c"]) as readonly string[],
    });
    const snapshot = structuredClone(history);
    record(history, "d");
    undo(history);
    redo(history);
    expect(history).toEqual(snapshot);
  });
});
