import type { Terminal } from "@xterm/xterm";
import { isUsableTerminalSize, type TerminalSize } from "@zashiki/shared";
import { flushWrites } from "./terminal-flush.js";
import {
  cursorForPullBack,
  isBeingRead,
  pullBackScrollback,
  type Repaint,
  repaintShift,
  splitRepaints,
} from "./terminal-repaint.js";

/** What the server opens every restore with (`RESTORE_CLEAR_PREFIX` in term_attach_pty.rs). */
export const RESTORE_START = "\x1b[?1049l\x1b[H\x1b[2J\x1b[3J";
/** zashiki's own OSC, which the server writes into a terminal's replay. */
const MARKER_START = "\x1b]7790;";
const MARKER_END = "\x07";
/** Longer than any marker; an OSC 7790 running past this is output, not a marker. */
const MAX_MARKER_LENGTH = 64;
const SCREEN_MARKER_START = `${MARKER_START}screen;`;
/** The current-screen marker carries a whole screen, so it gets a limit of its own. */
const MAX_SCREEN_MARKER_LENGTH = 8_000_000;
/** How long to wait for the rest of a repaint cut across chunks. */
const REPAINT_WAIT_MS = 50;
/**
 * How long a replay runs before the rest of the app gets a turn. Below `REPAINT_WAIT_MS`, so it does
 * not outlast another terminal's wait for a repaint.
 */
const REPLAY_SLICE_MS = 30;
const MAX_REPLAY_COLS = 2000;
export const MAX_REPLAY_ROWS = 1000;

export type ReplayMarker =
  | { kind: "end"; cockpitTerminalId?: string }
  | CurrentScreenMarker;

/** A terminal's screen as it is now, sent ahead of its replay (`current_screen_marker` in pty_host.rs). */
export interface CurrentScreenMarker {
  kind: "screen";
  cockpitTerminalId: string;
  size: TerminalSize;
  /** What to write into a cleared terminal of `size` to show the screen. */
  contents: string;
}

function screenSize(cols: string, rows: string): TerminalSize | null {
  const size = { cols: Number(cols), rows: Number(rows) };
  const usable =
    isUsableTerminalSize(size) &&
    size.cols <= MAX_REPLAY_COLS &&
    size.rows <= MAX_REPLAY_ROWS;
  return usable ? size : null;
}

function decodeBase64(encoded: string): string | null {
  try {
    return new TextDecoder().decode(
      Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0)),
    );
  } catch {
    return null;
  }
}

export function parseReplayMarker(data: string): ReplayMarker | null {
  if (data === "end") return { kind: "end" };
  const end = /^end;([A-Za-z0-9._:-]+)$/.exec(data);
  if (end) return { kind: "end", cockpitTerminalId: end[1] };
  const screen =
    /^screen;(\d+);(\d+);([A-Za-z0-9._:-]+);([A-Za-z0-9+/=]*)$/.exec(data);
  if (screen) {
    const [, cols = "", rows = "", cockpitTerminalId = "", encoded = ""] =
      screen;
    const size = screenSize(cols, rows);
    const contents = decodeBase64(encoded);
    if (!size || contents === null) return null;
    return { kind: "screen", cockpitTerminalId, size, contents };
  }
  return null;
}

/** Where the start of a marker may be cut off at the end of `text` (-1 if nowhere). */
function cutMarkerStart(text: string): number {
  for (
    let i = Math.max(0, text.length - MARKER_START.length + 1);
    i < text.length;
    i++
  ) {
    if (MARKER_START.startsWith(text.slice(i))) return i;
  }
  return -1;
}

/**
 * Splits output into text and replay markers. Markers are read only within a restore — from the
 * server's restore prefix to its end marker — so a program printing the same bytes changes nothing.
 * A marker cut across two chunks is held back until the rest arrives. One it cannot read, such as a
 * size marker in a saved history, is dropped.
 */
export function createReplayMarkerSplitter(): (
  chunk: string,
) => (string | ReplayMarker)[] {
  let replaying = false;
  /** The server puts a terminal's current screen only right after the restore start. */
  let atRestoreStart = false;
  let carry = "";
  return (chunk) => {
    const parts: (string | ReplayMarker)[] = [];
    let rest = carry + chunk;
    carry = "";
    while (rest) {
      if (!replaying) {
        const start = rest.indexOf(RESTORE_START);
        if (start === -1) {
          parts.push(rest);
          break;
        }
        const replayFrom = start + RESTORE_START.length;
        parts.push(rest.slice(0, replayFrom));
        rest = rest.slice(replayFrom);
        replaying = true;
        atRestoreStart = true;
        continue;
      }
      const open = rest.indexOf(MARKER_START);
      const restart = rest.indexOf(RESTORE_START);
      if (restart !== -1 && (open === -1 || restart < open)) {
        const replayFrom = restart + RESTORE_START.length;
        parts.push(rest.slice(0, replayFrom));
        rest = rest.slice(replayFrom);
        atRestoreStart = true;
        continue;
      }
      if (open === -1) {
        const cut = cutMarkerStart(rest);
        const whole = cut === -1 ? rest : rest.slice(0, cut);
        if (whole) {
          parts.push(whole);
          atRestoreStart = false;
        }
        if (cut !== -1) carry = rest.slice(cut);
        break;
      }
      const close = rest.indexOf(MARKER_END, open + MARKER_START.length);
      const length = (close === -1 ? rest.length : close) - open;
      const screenAllowed = atRestoreStart && open === 0;
      const limit =
        screenAllowed && rest.startsWith(SCREEN_MARKER_START, open)
          ? MAX_SCREEN_MARKER_LENGTH
          : MAX_MARKER_LENGTH;
      if (length > limit) {
        const past = open + MARKER_START.length;
        parts.push(rest.slice(0, past));
        rest = rest.slice(past);
        atRestoreStart = false;
        continue;
      }
      if (close === -1) {
        if (open > 0) {
          parts.push(rest.slice(0, open));
          atRestoreStart = false;
        }
        carry = rest.slice(open);
        break;
      }
      if (open > 0) parts.push(rest.slice(0, open));
      const marker = parseReplayMarker(
        rest.slice(open + MARKER_START.length, close),
      );
      if (marker && (marker.kind !== "screen" || screenAllowed))
        parts.push(marker);
      atRestoreStart = false;
      if (marker?.kind === "end") replaying = false;
      rest = rest.slice(close + MARKER_END.length);
    }
    return parts;
  };
}

type Write = { text: string; done?: () => void };
/**
 * Waits for every write before it to call back, then runs `run` (if any) and `done`. A `prompt` one
 * runs inside that callback, so xterm goes on with what is written next without waiting for another
 * timer; any other waits for the callback to return, as xterm re-parses the chunk it is in the middle
 * of when resized from inside it. A `replayed` one has xterm parse the writes before it at once.
 */
type Barrier = {
  run?: () => void;
  prompt?: boolean;
  replayed?: boolean;
  done?: () => void;
  released?: boolean;
};
type Step = Write | Barrier;

function once(fn: () => void): () => void {
  let called = false;
  return () => {
    if (called) return;
    called = true;
    fn();
  };
}

/** Watches what a writer does to `term`, to measure it. */
export interface ReplayObserver {
  /** Runs `run`, which takes rows a repaint repeats out of the scrollback. */
  pullBack?(run: () => void): void;
  /** A write came back from xterm, or a step waiting on the writes before it ran. */
  progressed?(): void;
}

/** What a writer holds that is not yet written. */
export interface WriterQueue {
  /** Steps not yet handed to xterm, the one waiting on the writes before it included. */
  queuedSteps: number;
  /** Writes handed to xterm whose callback has not come back. */
  xtermWrites: number;
}

/**
 * Runs every one of `fns`, reporting each failure on its own microtask instead of throwing: a throw
 * from a write callback ends xterm's write loop and nothing written after it is ever parsed.
 */
function runAll(...fns: (() => void)[]): void {
  for (const fn of fns) {
    try {
      fn();
    } catch (error) {
      queueMicrotask(() => {
        throw error;
      });
    }
  }
}

/**
 * Writes output to `term`, a replayed history included, at the terminal's own size.
 *
 * `done` runs once the whole chunk is written. Nothing empty is ever written: xterm's resize drops an
 * empty write and everything queued after it. After `dispose`, nothing more reaches `term`.
 * `onReplayEnd` runs once a replayed history is fully written, with the Cockpit Terminal the server
 * says it replayed.
 * Rows a whole-screen repaint writes again are first taken out of the scrollback, except from a live
 * terminal being read or selected from: a replay takes those out later. They stay when the terminal is
 * resized between counting them and taking them out, which would take out other rows, or once a live
 * terminal is being read or selected from.
 * `onCurrentScreen` gets a terminal's current screen as soon as it arrives, ahead of what is queued.
 * `onReplayStart` runs as a replay starts arriving, once per `onReplayEnd`: one starting before the last
 * one's end arrived (the connection was lost) takes its place.
 */
export function createReplayWriter(
  term: Pick<
    Terminal,
    "buffer" | "cols" | "hasSelection" | "resize" | "rows" | "write"
  >,
  onReplayEnd: (cockpitTerminalId?: string) => void = () => undefined,
  onCurrentScreen: (screen: CurrentScreenMarker) => void = () => undefined,
  onReplayStart: () => void = () => undefined,
  observer: ReplayObserver = {},
): {
  write(chunk: string, done: () => void): void;
  queue(): WriterQueue;
  dispose(): void;
} {
  const split = createReplayMarkerSplitter();
  const pending: Step[] = [];
  let unwritten = 0;
  let lastWrite: Write | null = null;
  let waiting: Barrier | null = null;
  let disposed = false;
  let callbacksRunning = 0;
  let flushing = false;
  let sliceStart = Number.NEGATIVE_INFINITY;
  let replaying = false;
  let endAwaited = false;
  let held = "";
  const heldDones: (() => void)[] = [];
  let heldTimer: ReturnType<typeof setTimeout> | null = null;

  const takeBackRepeatedRows = (
    repaint: Repaint,
    replayed: boolean,
    painted: Write,
  ): void => {
    if (!replayed && isBeingRead(term)) return;
    const shift = repaintShift(term, repaint);
    if (shift < 0) {
      painted.text = `\x1b[${term.rows};1H${"\n".repeat(-shift)}${painted.text}`;
      return;
    }
    const counted = { cols: term.cols, rows: term.rows };
    if (counted.rows < 2) return;
    let stopped = false;
    const steps: Step[] = [];
    for (let left = shift; left > 0; left -= counted.rows - 1) {
      const rows = Math.min(left, counted.rows - 1);
      const pullBack = (): void => {
        stopped ||=
          term.cols !== counted.cols ||
          term.rows !== counted.rows ||
          (!replayed && isBeingRead(term));
        if (!stopped) pullBackScrollback(term, rows);
      };
      steps.push(
        { text: cursorForPullBack(counted, rows) },
        {
          run: () => {
            if (observer.pullBack) observer.pullBack(pullBack);
            else pullBack();
          },
          replayed,
        },
      );
    }
    pending.unshift(...steps);
  };

  const addDone = (step: Step, done: () => void): void => {
    const before = step.done;
    step.done = () =>
      runAll(
        () => before?.(),
        () => done(),
      );
  };

  const repaintSteps = (repaint: Repaint, replayed: boolean): Step[] => {
    const painted: Write = { text: repaint.text };
    return [
      {
        run: () => takeBackRepeatedRows(repaint, replayed, painted),
        prompt: true,
        replayed,
      },
      painted,
    ];
  };

  const outputSteps = (output: string, flush: boolean): Step[] => {
    const split = splitRepaints(held + output, flush);
    held = split.held;
    const replayed = replaying;
    const steps = split.parts.flatMap((part): Step[] =>
      typeof part === "string"
        ? [{ text: part }]
        : repaintSteps(part, replayed),
    );
    const last = steps.at(-1);
    if (last) for (const done of heldDones.splice(0)) addDone(last, done);
    if (output.includes(RESTORE_START)) replaying = true;
    return steps;
  };

  const stopHeldTimer = (): void => {
    if (heldTimer !== null) clearTimeout(heldTimer);
    heldTimer = null;
  };

  const enqueue = (steps: Step[], done?: () => void): void => {
    if (!held) stopHeldTimer();
    else
      heldTimer ??= setTimeout(() => {
        heldTimer = null;
        enqueue(outputSteps("", true));
      }, REPAINT_WAIT_MS);
    const last = steps.at(-1);
    if (done && held) heldDones.push(done);
    else if (done && last) addDone(last, done);
    else if (done) steps.push({ done });
    pending.push(...steps);
    run();
  };

  const sliceSpent = (): boolean =>
    performance.now() - sliceStart >= REPLAY_SLICE_MS;

  const release = (barrier: Barrier): void => {
    if (barrier.released) return;
    barrier.released = true;
    const settle = (): void => {
      if (disposed) return;
      runAll(
        () => observer.progressed?.(),
        () => barrier.run?.(),
        () => barrier.done?.(),
        () => {
          waiting = null;
          run();
        },
      );
    };
    if (flushing && sliceSpent()) {
      setTimeout(() => {
        sliceStart = performance.now();
        settle();
      });
    } else if (barrier.prompt) settle();
    else queueMicrotask(settle);
  };

  const flush = (): void => {
    flushing = true;
    try {
      flushWrites(term);
    } finally {
      flushing = false;
    }
  };

  const run = (): void => {
    const xtermIdle = unwritten === 0 && callbacksRunning === 0;
    while (!waiting && pending.length > 0) {
      const step = pending.shift() as Step;
      if ("text" in step) {
        unwritten++;
        lastWrite = step;
        term.write(
          step.text,
          once(() => {
            unwritten--;
            if (!flushing) sliceStart = performance.now();
            callbacksRunning++;
            runAll(
              () => observer.progressed?.(),
              () => step.done?.(),
              () => unwritten === 0 && waiting && release(waiting),
            );
            callbacksRunning--;
          }),
        );
        continue;
      }
      if (!step.run && unwritten > 0 && lastWrite) {
        const before = lastWrite.done;
        const after = step.done;
        lastWrite.done = () =>
          runAll(
            () => before?.(),
            () => after?.(),
          );
        continue;
      }
      waiting = step;
      if (unwritten === 0) release(step);
    }
    if (xtermIdle && unwritten > 0 && waiting?.replayed && !sliceSpent())
      flush();
  };

  return {
    write(chunk, done) {
      if (disposed) return;
      const steps: Step[] = [];
      for (const part of split(chunk)) {
        if (typeof part === "string") {
          if (part.includes(RESTORE_START) && !endAwaited) {
            endAwaited = true;
            runAll(onReplayStart);
          }
          steps.push(...outputSteps(part, false));
        } else if (part.kind === "screen") runAll(() => onCurrentScreen(part));
        else {
          steps.push(...outputSteps("", true));
          replaying = false;
          endAwaited = false;
          const replayed = part.cockpitTerminalId;
          steps.push({ run: () => onReplayEnd(replayed), replayed: true });
        }
      }
      enqueue(steps, done);
    },
    queue: () => ({
      queuedSteps: pending.length + (waiting ? 1 : 0),
      xtermWrites: unwritten,
    }),
    dispose() {
      disposed = true;
      stopHeldTimer();
      pending.length = 0;
    },
  };
}
