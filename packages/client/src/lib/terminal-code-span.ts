import type { IBufferCell, ILink } from "@xterm/xterm";

import {
  cellAt,
  isInToolOutput,
  joinHardWraps,
  type SelectedRow,
} from "./terminal-hard-wrap.js";
import { isCmdClick } from "./terminal-links.js";

export interface StyledCell {
  chars: string;
  /** 2 for a wide character, 0 for the empty cell after it. */
  width: number;
  /** The text's own color, or null for default-colored, bold or highlighted text. */
  style: string | null;
}

export interface StyledRow {
  cells: StyledCell[];
  /** Whether the terminal itself wrapped onto this row from the one above. */
  softWrapped: boolean;
  /** Whether the row is part of a tool's output, which Claude Code cuts short of the terminal width. */
  inToolOutput?: boolean;
}

/** Inline code found on a row: the columns it covers there, and its whole text. */
export interface CodeSpan {
  start: number;
  end: number;
  text: string;
}

/** The columns text can take on a row: one table cell's, or the whole row's. */
interface Region {
  from: number;
  to: number;
  inTable: boolean;
}

/** One row's part of a piece of inline code. */
interface Piece {
  y: number;
  row: StyledRow;
  start: number;
  end: number;
  region: Region;
}

/** How many rows one piece of inline code may run over. */
const MAX_ROWS = 50;

const charsOf = (c: StyledCell): string =>
  c.chars !== "" ? c.chars : c.width === 0 ? "" : " ";

const textOf = (row: StyledRow, from = 0, to = row.cells.length): string =>
  row.cells.slice(from, to).map(charsOf).join("");

const isBlank = (c: StyledCell | undefined): boolean =>
  c === undefined || c.chars === "" || c.chars === " ";

function regionAt(row: StyledRow, x: number, cols: number): Region {
  const cell = cellAt(row.cells.map(charsOf), x);
  // Claude Code pads a cell's text with one space on each side.
  return cell === null
    ? { from: 0, to: cols, inTable: false }
    : { from: cell.left + 2, to: cell.right - 1, inTable: true };
}

const sameRegion = (a: Region, b: Region): boolean =>
  a.from === b.from && a.to === b.to && a.inTable === b.inTable;

/** The run of cells in the style of the cell at `x`, kept inside `region`. */
function runAt(
  y: number,
  row: StyledRow,
  x: number,
  region: Region,
): Piece | null {
  const style = row.cells[x]?.style ?? null;
  if (style === null) return null;
  let start = x;
  while (start > region.from && row.cells[start - 1]?.style === style) start--;
  let end = x + 1;
  while (end < region.to && row.cells[end]?.style === style) end++;
  return { y, row, start, end, region };
}

/** The used cells of a piece's region, as {@link joinHardWraps} reads a row. */
function selectedRowOf(p: Piece): SelectedRow {
  const { from, to, inTable } = p.region;
  const rowFrom = inTable ? from : 0;
  let used = from;
  for (let x = to - 1; x >= from; x--) {
    if (!isBlank(p.row.cells[x])) {
      used = x + Math.max(1, p.row.cells[x]?.width ?? 1);
      break;
    }
  }
  return {
    text: textOf(p.row, p.start, p.end),
    row: textOf(p.row, rowFrom, to).trimEnd(),
    end: used - rowFrom,
    softWrapped: !inTable && p.row.softWrapped,
    inToolOutput: !inTable && p.row.inToolOutput === true,
  };
}

const widthOf = (r: Region, cols: number): number =>
  r.inTable ? r.to - r.from : cols;

/** Whether `below` carries on the code of `above`, cut where Claude Code or the terminal wrapped it. */
function carriesOn(above: Piece, below: Piece, cols: number): boolean {
  const joined = joinHardWraps(
    [selectedRowOf(above), selectedRowOf(below)],
    widthOf(above.region, cols),
  );
  return !joined.includes("\n");
}

function lastUsed(row: StyledRow, r: Region): number | null {
  for (let x = r.to - 1; x >= r.from; x--) if (!isBlank(row.cells[x])) return x;
  return null;
}

function firstUsed(row: StyledRow, r: Region): number | null {
  for (let x = r.from; x < r.to; x++) if (!isBlank(row.cells[x])) return x;
  return null;
}

/** The piece on the neighbouring row `y` that the code in `p` could carry on into, if any. */
function neighbour(
  rowAt: (y: number) => StyledRow | undefined,
  p: Piece,
  y: number,
  cols: number,
): Piece | null {
  const row = rowAt(y);
  if (row === undefined) return null;
  const region = regionAt(row, p.region.from, cols);
  if (!sameRegion(region, p.region)) return null;
  const x = y < p.y ? lastUsed(row, region) : firstUsed(row, region);
  if (x === null) return null;
  const piece = runAt(y, row, x, region);
  const style = p.row.cells[p.start]?.style;
  if (piece === null || row.cells[x]?.style !== style) return null;
  return piece;
}

function wholeSpan(
  rowAt: (y: number) => StyledRow | undefined,
  first: Piece,
  cols: number,
): string {
  const pieces = [first];
  const isFirst = (p: Piece) =>
    firstUsed(p.row, p.region) === p.start || p.start === p.region.from;
  const isLast = (p: Piece) => {
    const last = lastUsed(p.row, p.region);
    return last !== null && last < p.end;
  };
  while (pieces.length < MAX_ROWS) {
    const top = pieces[0] as Piece;
    if (!isFirst(top)) break;
    const above = neighbour(rowAt, top, top.y - 1, cols);
    if (above === null || !isLast(above) || !carriesOn(above, top, cols)) break;
    pieces.unshift(above);
  }
  while (pieces.length < MAX_ROWS) {
    const bottom = pieces.at(-1) as Piece;
    if (!isLast(bottom)) break;
    const below = neighbour(rowAt, bottom, bottom.y + 1, cols);
    if (below === null || !isFirst(below) || !carriesOn(bottom, below, cols))
      break;
    pieces.push(below);
  }
  return joinHardWraps(
    pieces.map(selectedRowOf),
    widthOf(first.region, cols),
  ).trim();
}

/**
 * The inline code on row `y`: text Claude Code draws in a color of its own, in default-colored
 * surroundings. A piece that Claude Code or the terminal wrapped onto other rows comes back whole,
 * and inside a table cell it stays within that cell.
 */
export function codeSpansOn(
  rowAt: (y: number) => StyledRow | undefined,
  y: number,
  cols: number,
): CodeSpan[] {
  const row = rowAt(y);
  if (row === undefined) return [];
  const spans: CodeSpan[] = [];
  let x = 0;
  while (x < row.cells.length) {
    const piece = runAt(y, row, x, regionAt(row, x, cols));
    if (piece === null || textOf(row, piece.start, piece.end).trim() === "") {
      x = piece?.end ?? x + 1;
      continue;
    }
    spans.push({
      start: piece.start,
      end: piece.end,
      text: wholeSpan(rowAt, piece, cols),
    });
    x = piece.end;
  }
  return spans;
}

type StyledSourceCell = Pick<
  IBufferCell,
  | "getChars"
  | "getWidth"
  | "isFgDefault"
  | "isBgDefault"
  | "isBold"
  | "isInverse"
  | "getFgColorMode"
  | "getFgColor"
>;

/** What {@link codeSpanLinksOn} reads of a terminal. */
export interface StyledSource {
  cols: number;
  buffer: {
    active: {
      getLine(y: number):
        | {
            isWrapped: boolean;
            getCell(x: number): StyledSourceCell | undefined;
            translateToString(trimRight?: boolean): string;
          }
        | undefined;
    };
  };
}

function styledRowAt(term: StyledSource, y: number): StyledRow | undefined {
  const line = term.buffer.active.getLine(y);
  if (line === undefined) return undefined;
  const cells: StyledCell[] = [];
  for (let x = 0; x < term.cols; x++) {
    const cell = line.getCell(x);
    const plain =
      cell === undefined ||
      cell.isFgDefault() ||
      !cell.isBgDefault() ||
      cell.isBold() !== 0 ||
      cell.isInverse() !== 0;
    cells.push({
      chars: cell?.getChars() ?? "",
      width: cell?.getWidth() ?? 1,
      style: plain ? null : `${cell.getFgColorMode()}:${cell.getFgColor()}`,
    });
  }
  const textAt = (at: number): string =>
    term.buffer.active.getLine(at)?.translateToString(true) ?? "";
  return {
    cells,
    softWrapped: line.isWrapped,
    inToolOutput: isInToolOutput(textAt, y),
  };
}

/**
 * Links over the inline code on a buffer line (1-based, as xterm asks for them) that copy the whole
 * code on Cmd+click. `shown` decides whether hovering one underlines it.
 */
export function codeSpanLinksOn(
  term: StyledSource,
  bufferLineNumber: number,
  copy: (text: string) => void,
  shown: boolean,
): ILink[] {
  const y = bufferLineNumber - 1;
  return codeSpansOn((at) => styledRowAt(term, at), y, term.cols).map(
    (span) => ({
      range: {
        start: { x: span.start + 1, y: bufferLineNumber },
        end: { x: span.end, y: bufferLineNumber },
      },
      text: span.text,
      decorations: { underline: shown, pointerCursor: shown },
      activate: (event) => {
        if (isCmdClick(event)) copy(span.text);
      },
    }),
  );
}
