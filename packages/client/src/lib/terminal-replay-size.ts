import type { Terminal } from "@xterm/xterm";
import { isUsableTerminalSize, type TerminalSize } from "@zashiki/shared";

/** zashiki's own OSC, which the server writes into a terminal's replayed history. */
const MARKER_START = "\x1b]7790;";
const MARKER_END = "\x07";
/** Longer than any marker; an unterminated start this far back is output, not a marker. */
const MAX_MARKER_LENGTH = 64;

export type ReplayMarker =
  | { kind: "size"; size: TerminalSize }
  | { kind: "end" };

export function parseReplayMarker(data: string): ReplayMarker | null {
  if (data === "end") return { kind: "end" };
  const match = /^size;(\d+);(\d+)$/.exec(data);
  if (!match) return null;
  const size = { cols: Number(match[1]), rows: Number(match[2]) };
  return isUsableTerminalSize(size) ? { kind: "size", size } : null;
}

/** Where a marker may start at the end of `text` and continue in the next chunk (-1 if nowhere). */
function partialMarkerStart(text: string): number {
  const from = Math.max(0, text.length - MAX_MARKER_LENGTH);
  const open = text.indexOf(MARKER_START, from);
  if (open !== -1) return open;
  for (
    let i = Math.max(from, text.length - MARKER_START.length + 1);
    i < text.length;
    i++
  ) {
    if (MARKER_START.startsWith(text.slice(i))) return i;
  }
  return -1;
}

/**
 * Splits output into text and replay markers. A marker cut across two chunks is held back until the
 * rest arrives.
 */
export function createReplayMarkerSplitter(): (
  chunk: string,
) => (string | ReplayMarker)[] {
  let carry = "";
  return (chunk) => {
    let text = carry + chunk;
    carry = "";
    const parts: (string | ReplayMarker)[] = [];
    for (;;) {
      const open = text.indexOf(MARKER_START);
      if (open === -1) break;
      const close = text.indexOf(MARKER_END, open + MARKER_START.length);
      if (close === -1) break;
      if (open > 0) parts.push(text.slice(0, open));
      const marker = parseReplayMarker(
        text.slice(open + MARKER_START.length, close),
      );
      if (marker) parts.push(marker);
      text = text.slice(close + MARKER_END.length);
    }
    const held = partialMarkerStart(text);
    if (held !== -1) {
      carry = text.slice(held);
      text = text.slice(0, held);
    }
    if (text) parts.push(text);
    return parts;
  };
}

type Step = { text: string; done?: () => void } | { marker: ReplayMarker };

/**
 * Writes output to `term`, rebuilding a replayed history at the sizes its output was written at and
 * returning to the view's own size (`ownSize`) when the replay ends. Claude Code redraws by moving the
 * cursor up as many rows as its output wrapped to; replayed at another width, those moves land on the
 * wrong rows and leave lines behind twice. Only `term` is resized: the PTY keeps the view's size.
 *
 * xterm re-parses the chunk it is in the middle of when resized, so a resize waits until everything
 * before it has been written and the write has returned. `done` runs once the whole chunk is written.
 */
export function createReplaySizedWriter(
  term: Pick<Terminal, "write" | "resize">,
  ownSize: () => TerminalSize | null,
): (chunk: string, done: () => void) => void {
  const split = createReplayMarkerSplitter();
  const pending: Step[] = [];
  let waitingToResize = false;

  const resize = (marker: ReplayMarker): void => {
    const size = marker.kind === "end" ? ownSize() : marker.size;
    if (size) term.resize(size.cols, size.rows);
  };

  const run = (): void => {
    while (!waitingToResize && pending.length > 0) {
      const step = pending.shift() as Step;
      if ("text" in step) {
        term.write(step.text, step.done);
        continue;
      }
      waitingToResize = true;
      term.write("", () =>
        queueMicrotask(() => {
          resize(step.marker);
          waitingToResize = false;
          run();
        }),
      );
    }
  };

  return (chunk, done) => {
    const steps: Step[] = split(chunk).map((part) =>
      typeof part === "string" ? { text: part } : { marker: part },
    );
    const last = steps.at(-1);
    if (last && "text" in last) last.done = done;
    else steps.push({ text: "", done });
    pending.push(...steps);
    run();
  };
}
