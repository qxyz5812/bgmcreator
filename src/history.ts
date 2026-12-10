/** Immutable undo/redo stack of project texts. Pure: every function returns a new object. */
export interface History {
  readonly present: string;
  readonly past: readonly string[];
  readonly future: readonly string[];
}

export const HISTORY_LIMIT = 50;

export function createHistory(initial: string): History {
  return { present: initial, past: [], future: [] };
}

/** Record an edit; identical text is a no-op. A new edit always clears redo. */
export function record(history: History, next: string, limit = HISTORY_LIMIT): History {
  if (next === history.present) return history;
  const past = [...history.past, history.present];
  if (past.length > limit) past.splice(0, past.length - limit);
  return { present: next, past, future: [] };
}

export function undo(history: History): History {
  if (history.past.length === 0) return history;
  return {
    present: history.past[history.past.length - 1],
    past: history.past.slice(0, -1),
    future: [history.present, ...history.future],
  };
}

export function redo(history: History): History {
  if (history.future.length === 0) return history;
  return {
    present: history.future[0],
    past: [...history.past, history.present],
    future: history.future.slice(1),
  };
}
