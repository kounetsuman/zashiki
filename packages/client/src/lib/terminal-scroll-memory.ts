import { rowInk } from "./terminal-repaint.js";

export interface TerminalViewport {
  readonly type: "normal" | "alternate";
  readonly viewportY: number;
  readonly baseY: number;
}

/** How long after a switch the replayed history may take to reach the remembered line. */
export const SCROLL_RESTORE_WINDOW_MS = 5000;

/** The part of a terminal's buffer a place in its history is kept from and found again in. */
export interface HistoryBuffer extends TerminalViewport {
  readonly length: number;
  getLine(
    y: number,
  ): { translateToString(trimRight?: boolean): string } | undefined;
}

/** Where a viewport scrolled back from the latest output was in the history. */
export interface HistoryPlace {
  /** The row at its top, at the width it was left at. */
  readonly row: number;
  readonly cols: number;
  /** How many rows the buffer had. */
  readonly length: number;
  /** The blank rows at its top. */
  readonly blankRows: number;
  /** The characters from its first row with any, as {@link rowInk} reads them. */
  readonly ink: string;
}

const PLACE_INK_LENGTH = 400;
/** Rules drawn across the screen, as long as it is wide. */
const RULES = /[─━═]+/g;
/** Less of the text than this is found by chance elsewhere. */
const MIN_INK_LENGTH = 12;

/**
 * The place in the history to bring a Cockpit Terminal back to on return. Null when the viewport shows
 * the latest output, or a full-screen program.
 */
export function rememberedPlace(
  buffer: HistoryBuffer,
  cols: number,
): HistoryPlace | null {
  if (buffer.type === "alternate" || buffer.viewportY >= buffer.baseY) {
    return null;
  }
  const row = buffer.viewportY;
  let blankRows = 0;
  let ink = "";
  for (let y = row; y < buffer.length && ink.length < PLACE_INK_LENGTH; y++) {
    ink += inkAt(buffer, y);
    if (ink === "") blankRows++;
  }
  return {
    row,
    cols,
    length: buffer.length,
    blankRows,
    ink: ink.slice(0, PLACE_INK_LENGTH),
  };
}

function inkAt(buffer: HistoryBuffer, y: number): string {
  return rowInk(buffer.getLine(y)?.translateToString(true) ?? "").replace(
    RULES,
    "",
  );
}

/**
 * The row of a remembered place in a history replayed at another width. Rows wrap differently there and
 * a repaint written for the old width leaves rows behind, so the place is looked up by its text, read
 * across rows. Of several the same, the one about as far into the history is taken; text that is
 * nowhere whole is looked up by ever shorter pieces of it, and failing that by how far in it was.
 */
export function findPlace(buffer: HistoryBuffer, place: HistoryPlace): number {
  const expected = Math.round((place.row / place.length) * buffer.length);
  const starts: number[] = [];
  const inks: string[] = [];
  let total = 0;
  for (let y = 0; y < buffer.length; y++) {
    const ink = inkAt(buffer, y);
    starts.push(total);
    inks.push(ink);
    total += ink.length;
  }
  const history = inks.join("");
  for (
    let length = place.ink.length;
    length >= MIN_INK_LENGTH;
    length = Math.floor(length / 2)
  ) {
    for (let from = 0; from + length <= place.ink.length; from += length) {
      const at = nearestTo(
        starts[expected] ?? total,
        history,
        place.ink.slice(from, from + length),
      );
      if (at !== null)
        return Math.max(
          0,
          rowHolding(starts, Math.max(0, at - from)) - place.blankRows,
        );
    }
  }
  return expected;
}

function nearestTo(
  position: number,
  history: string,
  piece: string,
): number | null {
  const after = history.indexOf(piece, position);
  const before = history.lastIndexOf(piece, position);
  if (after === -1) return before === -1 ? null : before;
  if (before === -1) return after;
  return after - position < position - before ? after : before;
}

/** The last row starting at or before `position`: the one with ink, where blank rows start there too. */
function rowHolding(starts: readonly number[], position: number): number {
  let low = 0;
  let high = starts.length - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((starts[middle] ?? 0) <= position) low = middle;
    else high = middle - 1;
  }
  return low;
}

export type RestoreStep = "wait" | "scroll" | "give-up";

/**
 * Whether the history replayed on a switch is far enough along to scroll back to the remembered line.
 * The line is null until it is found, which at another width takes the whole history.
 * It must sit above the bottom: only a scroll up stops xterm from following new output. A
 * history that never gets there (trimmed meanwhile) is given up on rather than jumped up later.
 */
export function restoreStep(
  line: number | null,
  baseY: number,
  elapsedMs: number,
): RestoreStep {
  if (elapsedMs >= SCROLL_RESTORE_WINDOW_MS) return "give-up";
  return line !== null && baseY > line ? "scroll" : "wait";
}
