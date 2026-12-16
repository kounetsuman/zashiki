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
export function rowInk(row: string): string {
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

interface BufferLine {
  /** The row it starts at. */
  row: number;
  /** Its characters across the rows it wraps onto, as {@link rowInk} reads them. */
  ink: string;
}

/**
 * The lines from `count` lines above `row` to the bottom of the screen, a line wrapped onto several
 * rows taken whole so that they compare with what a repaint wrote at another width.
 */
function linesFrom(
  buffer: Terminal["buffer"]["active"],
  row: number,
  count: number,
  end: number,
): BufferLine[] {
  const wrapped = (y: number): boolean => buffer.getLine(y)?.isWrapped ?? false;
  let start = row;
  while (start > 0 && wrapped(start)) start--;
  for (let found = 0; start > 0 && found < count; ) {
    start--;
    if (!wrapped(start)) found++;
  }
  const lines: BufferLine[] = [];
  for (let y = start; y < end; ) {
    let ink = "";
    let next = y;
    do {
      ink += rowInk(buffer.getLine(next)?.translateToString(true) ?? "");
      next++;
    } while (next < end && wrapped(next));
    lines.push({ row: y, ink });
    y = next;
  }
  return lines;
}

/**
 * How far the top of the screen has to move for a repaint to land on the lines it writes again: back
 * into the scrollback (positive rows) or, on a terminal taller than the one it was painted for, on into
 * it (negative). The repaint is lined up with the lines around the top of the screen where the most in
 * a run are the same, its rows and the terminal's lines compared whole whatever width either was
 * written at. A run of only a few lines has to reach below the top of the screen, and lines that line
 * up there already are no repeat. Rows are taken back only from a terminal at least as tall as the
 * repaint's, which erases all it shows.
 */
export function repaintShift(
  term: Pick<Terminal, "buffer" | "rows">,
  repaint: Repaint,
): number {
  const buffer = term.buffer.active;
  if (buffer.type !== "normal") return 0;
  const taller = repaint.erasedRows < term.rows;
  const lines = linesFrom(
    buffer,
    buffer.baseY,
    taller ? 0 : repaint.rows.length,
    buffer.baseY + term.rows,
  );
  const onScreen = lines.findIndex((line) => line.row >= buffer.baseY);
  const top = onScreen === -1 ? lines.length : onScreen;
  const runFrom = (at: number): number => {
    const differs = repaint.rows.findIndex(
      (row, i) => lines[at + i]?.ink !== row,
    );
    return differs === -1 ? repaint.rows.length : differs;
  };
  const inkedRows = (from: number, to: number): number =>
    new Set(repaint.rows.slice(from, to).filter((row) => row !== "")).size;
  const unshifted = lines[top]?.row === buffer.baseY ? runFrom(top) : 0;
  let shift = 0;
  let longest = unshifted;
  for (let above = unshifted + 1; !taller && above <= top; above++) {
    const run = runFrom(top - above);
    if (run <= longest || run < above) continue;
    const inked = inkedRows(0, above);
    if (inked === 0 || (inked < ENOUGH_ROWS && inkedRows(above, run) === 0))
      continue;
    longest = run;
    shift = buffer.baseY - (lines[top - above]?.row ?? buffer.baseY);
  }
  if (!taller || shift !== 0) return shift;
  const lowest = buffer.baseY + term.rows - repaint.erasedRows;
  for (let at = top + 1; (lines[at]?.row ?? lowest + 1) <= lowest; at++) {
    const run = runFrom(at);
    if (run <= longest || inkedRows(0, run) < ENOUGH_ROWS) continue;
    longest = run;
    shift = buffer.baseY - (lines[at]?.row ?? buffer.baseY);
  }
  return shift;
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
