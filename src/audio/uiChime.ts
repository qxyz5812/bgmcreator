export type UiChimeKind = "success" | "failure";

export type UiChimeNote = {
  frequency: number;
  startMs: number;
  durationMs: number;
  fadeInMs: number;
  fadeOutMs: number;
  gain: number;
  waveform: OscillatorType;
};

export type UiChimeSpec = {
  durationMs: number;
  notes: readonly UiChimeNote[];
};

export const UI_CHIME_SPECS: Record<UiChimeKind, UiChimeSpec> = {
  success: {
    durationMs: 220,
    notes: [
      {
        frequency: 660,
        startMs: 0,
        durationMs: 100,
        fadeInMs: 8,
        fadeOutMs: 25,
        gain: 0.08,
        waveform: "sine",
      },
      {
        frequency: 880,
        startMs: 100,
        durationMs: 120,
        fadeInMs: 8,
        fadeOutMs: 35,
        gain: 0.08,
        waveform: "sine",
      },
    ],
  },
  failure: {
    durationMs: 280,
    notes: [
      {
        frequency: 220,
        startMs: 0,
        durationMs: 130,
        fadeInMs: 8,
        fadeOutMs: 35,
        gain: 0.08,
        waveform: "triangle",
      },
      {
        frequency: 165,
        startMs: 130,
        durationMs: 150,
        fadeInMs: 8,
        fadeOutMs: 45,
        gain: 0.08,
        waveform: "triangle",
      },
    ],
  },
};

export type UiChimePlayer = {
  /** Call synchronously inside the user gesture, before any async work. */
  prepare(): void;
  play(kind: UiChimeKind): Promise<void>;
};

type AudioContextConstructor = new () => AudioContext;

function resolveAudioContextConstructor(): AudioContextConstructor | null {
  const scope = globalThis as typeof globalThis & {
    AudioContext?: AudioContextConstructor;
    webkitAudioContext?: AudioContextConstructor;
  };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

function scheduleChime(context: AudioContext, spec: UiChimeSpec): void {
  const base = context.currentTime;
  for (const note of spec.notes) {
    let oscillator: OscillatorNode | null = null;
    let gain: GainNode | null = null;
    try {
      oscillator = context.createOscillator();
      gain = context.createGain();
      const start = base + note.startMs / 1000;
      const end = start + note.durationMs / 1000;
      const fadeInEnd = start + note.fadeInMs / 1000;
      const fadeOutStart = end - note.fadeOutMs / 1000;
      oscillator.type = note.waveform;
      oscillator.frequency.setValueAtTime(note.frequency, start);
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(note.gain, fadeInEnd);
      if (fadeOutStart > fadeInEnd) gain.gain.setValueAtTime(note.gain, fadeOutStart);
      gain.gain.linearRampToValueAtTime(0, end);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(start);
      oscillator.stop(end);
    } catch {
      try {
        oscillator?.disconnect();
      } catch {
        // ignore
      }
      try {
        gain?.disconnect();
      } catch {
        // ignore
      }
    }
  }
}

// Independent AudioContext and nodes so UI chimes never touch SFX preview state.
export function createUiChime(): UiChimePlayer {
  let context: AudioContext | null = null;

  function getContext(): AudioContext | null {
    try {
      if (context && context.state !== "closed") return context;
      const Ctor = resolveAudioContextConstructor();
      if (!Ctor) return null;
      context = new Ctor();
      return context;
    } catch {
      return null;
    }
  }

  function prepare(): void {
    try {
      const target = getContext();
      if (!target) return;
      if (target.state === "running") return;
      const resuming = target.resume();
      if (resuming && typeof resuming.catch === "function") resuming.catch(() => {});
    } catch {
      // Browsers without audio or blocked autoplay stay silent; toast still informs.
    }
  }

  async function play(kind: UiChimeKind): Promise<void> {
    try {
      const target = getContext();
      if (!target) return;
      if (target.state !== "running") {
        try {
          await target.resume();
        } catch {
          return;
        }
      }
      if (target.state !== "running") return;
      scheduleChime(target, UI_CHIME_SPECS[kind]);
    } catch {
      // A failed chime never blocks or changes the action result.
    }
  }

  return { prepare, play };
}

export const uiChime: UiChimePlayer = createUiChime();
