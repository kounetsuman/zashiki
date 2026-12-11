import type { Terminal } from "@xterm/xterm";

/** How Claude Code repaints its whole screen: from the top, erase each row in place, then go back. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences
const REPAINT = /\x1b\[H((?:\x1b\[2K\x1b\[1B)+)\x1b\[H/g;
const ERASE_ROW_LENGTH = "\x1b[2K\x1b[1B".length;
/** A repaint's opening cut off by the end of a chunk. */
const CUT_REPAINT =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences
  /\x1b(?:\[(?:H(?:\x1b\[2K\x1b\[1B)*(?:\x1b\[2K)?(?:\x1b(?:\[[12]?)?)?)?)?$/;
const MAX_CUT_REPAINT_LENGTH = 1000 * ERASE_ROW_LENGTH;
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences
const CURSOR_UP = /\x1b\[\d*A/;
const ESCAPES_AND_SPACE =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: terminal escape sequences
  /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[\x30-\x3f]*[\x20-\x2f]*[\x40-\x7e]|\x1b.|[\x00-\x1f\x7f]|\s/g;

/** As many different rows in a run as are no coincidence. */
const ENOUGH_ROWS = 3;

/** Output opening with a whole-screen repaint. */
export interface Repaint {
  text: string;
  /** The rows it writes from the top of the screen, as {@link rowInk} reads them. */
  rows: string[];
  erasedRows: number;
}

/** A row's characters without spacing, which a program may write as cursor moves instead. */
function rowInk(row: string): string {
  return row.replace(ESCAPES_AND_SPACE, "");
}

/**
 * Splits output at each whole-screen repaint. A repaint whose rows have not all arrived comes back as
 * `held`, to be passed again in front of what follows; with `flush`, nothing is held.
 */
export function splitRepaints(
  output: string,
  flush: boolean,
): { parts: (string | Repaint)[]; held: string } {
  const parts: (string | Repaint)[] = [];
  const starts = [...output.matchAll(REPAINT)];
  const plain = output.slice(0, starts[0]?.index ?? output.length);
  for (const [i, start] of starts.entries()) {
    const next = starts[i + 1]?.index;
    const text = output.slice(start.index, next);
    const screenRows = (start[1] ?? "").length / ERASE_ROW_LENGTH;
    const body = text.slice(start[0].length);
    const up = body.search(CURSOR_UP);
    const painted = (up === -1 ? body : body.slice(0, up)).split("\n");
    const whole =
      up !== -1 || next !== undefined || painted.length > screenRows;
    if (!whole && !flush) {
      if (plain) parts.unshift(plain);
      return { parts, held: text };
    }
    parts.push({
      text,
      rows: painted.slice(0, -1).slice(0, screenRows).map(rowInk),
      erasedRows: screenRows,
    });
  }
  if (plain) parts.unshift(plain);
  const last = parts.at(-1);
  if (flush || last === undefined) return { parts, held: "" };
  const tail = typeof last === "string" ? last : last.text;
  const cut = tail.slice(-MAX_CUT_REPAINT_LENGTH).match(CUT_REPAINT);
  if (!cut) return { parts, held: "" };
  const kept = tail.slice(0, tail.length - cut[0].length);
  parts.pop();
  if (kept)
    parts.push(typeof last === "string" ? kept : { ...last, text: kept });
  return { parts, held: cut[0] };
}

/**
 * How many rows at the end of the scrollback a repaint is about to write again: the repaint is lined
 * up with the scrollback and the screen below it where the most rows in a run are the same. A run
 * of only a few rows has to reach into the screen, and rows that line up without the scrollback too
 * are no repeat.
 */
export function repeatedScrollbackRows(
  term: Pick<Terminal, "buffer" | "rows">,
  repaint: Repaint,
): number {
  const buffer = term.buffer.active;
  if (buffer.type !== "normal" || repaint.erasedRows < term.rows) return 0;
  const most = Math.min(buffer.baseY, term.rows - 1, repaint.rows.length);
  const around = Array.from({ length: most + term.rows }, (_, i) =>
    rowInk(
      buffer.getLine(buffer.baseY - most + i)?.translateToString(true) ?? "",
    ),
  );
  const runFrom = (k: number): number => {
    const differs = repaint.rows.findIndex(
      (row, i) => around[most - k + i] !== row,
    );
    return differs === -1 ? repaint.rows.length : differs;
  };
  const inkedRows = (from: number, to: number): number =>
    new Set(repaint.rows.slice(from, to).filter((row) => row !== "")).size;
  const unshifted = runFrom(0);
  let repeated = 0;
  let longest = unshifted;
  for (let k = unshifted + 1; k <= most; k++) {
    const run = runFrom(k);
    if (run <= longest || run < k) continue;
    const inked = inkedRows(0, k);
    if (inked === 0 || (inked < ENOUGH_ROWS && inkedRows(k, run) === 0))
      continue;
    longest = run;
    repeated = k;
  }
  return repeated;
}

/** Whether the viewer is reading or selecting what taking rows off the scrollback would disturb. */
export function isBeingRead(
  term: Pick<Terminal, "buffer" | "hasSelection">,
): boolean {
  const { baseY, viewportY } = term.buffer.active;
  return viewportY < baseY || term.hasSelection();
}

/** Moves the cursor to where {@link pullBackScrollback} needs it. */
export function cursorForPullBack(
  term: Pick<Terminal, "rows">,
  rows: number,
): string {
  return `\x1b[${term.rows - rows};1H`;
}

/**
 * Moves the last `rows` rows of the scrollback back onto the screen, dropping as many from its bottom.
 * xterm drops the rows below the cursor when made shorter, and takes rows back from the scrollback
 * when made taller with none below it.
 */
export function pullBackScrollback(
  term: Pick<Terminal, "cols" | "resize" | "rows">,
  rows: number,
): void {
  const { cols, rows: screenRows } = term;
  term.resize(cols, screenRows - rows);
  term.resize(cols, screenRows);
}
