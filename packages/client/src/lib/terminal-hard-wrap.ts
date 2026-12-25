import type {
  IBufferCell,
  IBufferLine,
  IBufferRange,
  Terminal,
} from "@xterm/xterm";

/** One row of a terminal selection. */
export interface SelectedRow {
  /** The selected part of the row. */
  text: string;
  /** The whole row, trailing blanks dropped. */
  row: string;
  /** Cells the row uses, up to its last non-blank one. */
  end: number;
  /** Whether the terminal itself wrapped onto this row from the one above. */
  softWrapped: boolean;
  /** Whether the row is part of a tool's output, which Claude Code draws under `⎿`. */
  inToolOutput: boolean;
}

/** How far short of the terminal width Claude Code cuts the rows of a tool's output. */
const TOOL_OUTPUT_MARGIN = 5;
const TOOL_OUTPUT_INDENT = 5;

const WIDE =
  /[ᄀ-ᅟ⺀-〾ぁ-㏿㐀-䶿一-鿿ꀀ-꓏가-힣豈-﫿︰-﹏＀-｠￠-￦\u{1F300}-\u{1F64F}\u{1F900}-\u{1F9FF}\u{20000}-\u{3FFFD}]/u;
/**
 * Rows Claude Code starts with a marker of its own (including the `… +N lines` of a folded output), a
 * list item, or a table border: never a continuation.
 */
const STARTS_ITS_OWN_ROW =
  /^(?:[-*+•]\s|\d+[.)]\s|… \+\d|[⏺●⎿>]|[│┃├└┌┐┘┤┬┴┼─╭╰╮╯])/u;
const TABLE_ROW = /^[│┃├└┌╭╰─]/u;
/** A table row written with pipes, as opposed to a shell pipe that moved down. */
const PIPE_TABLE_ROW = /^\|.*\|$/u;

const charWidth = (ch: string): number => (WIDE.test(ch) ? 2 : 1);
const widthOf = (s: string): number =>
  [...s].reduce((w, ch) => w + charWidth(ch), 0);
const isWide = (ch: string | undefined): boolean =>
  ch !== undefined && WIDE.test(ch);

/**
 * How the break between two rows reads back: a real line break ("\n"), or a wrap Claude Code made
 * at the terminal width — rejoined with a space where it moved a word down, and with nothing where
 * it cut a word longer than a row (a URL, a path, a command) or Japanese text, which Claude Code only
 * ever cuts at a full row. A tool's output is cut
 * at its edge whatever the words, so there only a full row counts as a wrap.
 */
function breakBetween(
  prev: SelectedRow,
  next: SelectedRow,
  cols: number,
): string {
  if (next.softWrapped) return "";
  const head = next.row.trimStart();
  const tail = prev.row.trimEnd();
  if (head === "" || tail === "") return "\n";
  if (
    STARTS_ITS_OWN_ROW.test(head) ||
    PIPE_TABLE_ROW.test(head) ||
    TABLE_ROW.test(tail.trimStart()) ||
    PIPE_TABLE_ROW.test(tail.trimStart())
  )
    return "\n";
  const first = [...head][0];
  const last = [...tail].at(-1);
  const firstWord = head.match(/^\S+/)?.[0] ?? "";
  const lastWord = tail.match(/\S+$/)?.[0] ?? "";
  const indent = next.row.length - head.length;
  const edge = prev.inToolOutput ? cols - TOOL_OUTPUT_MARGIN : cols;
  const rowRoom = edge - indent;
  const nextCharDidNotFit = prev.end + charWidth(first ?? " ") > edge;
  if (prev.inToolOutput) return nextCharDidNotFit ? "" : "\n";
  const japaneseEitherSide = isWide(first) || isWide(last);
  if (nextCharDidNotFit)
    return japaneseEitherSide ||
      widthOf(lastWord) + widthOf(firstWord) > rowRoom
      ? ""
      : " ";
  if (isWide(first)) return "\n";
  const wordMovedDown =
    widthOf(firstWord) <= rowRoom && prev.end + 1 + widthOf(firstWord) > edge;
  return wordMovedDown ? " " : "\n";
}

/**
 * The selection with the breaks Claude Code made at the terminal width (`cols`) joined back, judged
 * from where each row ends. Rows the terminal wrapped itself stay joined as it joins them.
 */
export function joinHardWraps(rows: SelectedRow[], cols: number): string {
  let out = rows[0]?.text ?? "";
  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1] as SelectedRow;
    const next = rows[i] as SelectedRow;
    if (next.softWrapped) {
      out += next.text;
      continue;
    }
    const edgeLeftBlank = prev.text.trim() === "" || next.text.trim() === "";
    const sep = edgeLeftBlank ? "\n" : breakBetween(prev, next, cols);
    if (sep === "\n") out += `\n${next.text}`;
    else out = `${out.replace(/[ \t]+$/, "")}${sep}${next.text.trimStart()}`;
  }
  return out;
}

/** How far above a selection to look for the `⎿` that opens the tool output it starts in. */
const LOOK_BACK_ROWS = 1000;

/**
 * Whether a tool's output goes on at `row`: it opens at `⎿` and goes on while rows are indented under
 * it, across blank rows. `carried` is what held for the row above; null when `row` alone does not
 * settle it.
 */
function toolOutputAfter(row: string, carried: boolean | null): boolean | null {
  const head = row.trimStart();
  if (head === "") return carried;
  if (head.startsWith("⎿")) return true;
  if (row.length - head.length < TOOL_OUTPUT_INDENT) return false;
  return carried;
}

/** What {@link selectedRowsOf} reads of a terminal. */
export interface SelectionSource {
  cols: number;
  getSelectionPosition(): IBufferRange | undefined;
  buffer: {
    active: {
      getLine(y: number):
        | (Pick<IBufferLine, "isWrapped" | "translateToString"> & {
            getCell(
              x: number,
            ): Pick<IBufferCell, "getChars" | "getWidth"> | undefined;
          })
        | undefined;
    };
  };
}

/** The rows of the terminal's selection, or null without one. */
export function selectedRowsOf(term: SelectionSource): SelectedRow[] | null {
  const range = term.getSelectionPosition();
  if (!range) return null;
  const rows: SelectedRow[] = [];
  const rowAt = (y: number): string =>
    term.buffer.active.getLine(y)?.translateToString(true) ?? "";
  let inToolOutput = false;
  for (
    let y = range.start.y;
    y >= Math.max(0, range.start.y - LOOK_BACK_ROWS);
    y--
  ) {
    const settled = toolOutputAfter(rowAt(y), null);
    if (settled !== null) {
      inToolOutput = settled;
      break;
    }
  }
  for (let y = range.start.y; y <= range.end.y; y++) {
    const line = term.buffer.active.getLine(y);
    if (!line) continue;
    const from = y === range.start.y ? range.start.x : 0;
    const to = y === range.end.y ? range.end.x : term.cols;
    let end = 0;
    for (let x = term.cols - 1; x >= 0; x--) {
      const cell = line.getCell(x);
      const chars = cell?.getChars() ?? "";
      if (chars !== "" && chars !== " ") {
        end = x + Math.max(1, cell?.getWidth() ?? 1);
        break;
      }
    }
    const row = line.translateToString(true);
    if (y > range.start.y)
      inToolOutput = toolOutputAfter(row, inToolOutput) ?? inToolOutput;
    rows.push({
      text: line.translateToString(true, from, to),
      row,
      end,
      softWrapped: y > range.start.y && line.isWrapped,
      inToolOutput,
    });
  }
  return rows;
}

/** A table cell, by the columns of the borders on each side. */
export interface TableCell {
  left: number;
  right: number;
}

const BORDER = /[│┃]/u;
const TABLE_RULE = /^\s*[├└┌╭╰]/u;

const isRuleOrBlank = (row: string): boolean =>
  row.trim() === "" || TABLE_RULE.test(row);

/** Each character of `row` with the column it starts at. */
function placed(row: string): { ch: string; col: number }[] {
  const out: { ch: string; col: number }[] = [];
  let col = 0;
  for (const ch of row) {
    out.push({ ch, col });
    col += charWidth(ch);
  }
  return out;
}

/** The columns of the borders of a row Claude Code draws inside a table, or null for any other row. */
function bordersOf(row: string): number[] | null {
  const chars = placed(row);
  const first = chars.find((c) => c.ch !== " ");
  if (first === undefined || !BORDER.test(first.ch)) return null;
  const borders = chars.filter((c) => BORDER.test(c.ch)).map((c) => c.col);
  return borders.length >= 2 ? borders : null;
}

/** The cell of a table row that `col` falls in; a border counts as the start of the cell to its right. */
export function cellAt(row: string, col: number): TableCell | null {
  const borders = bordersOf(row);
  if (borders === null) return null;
  for (let i = 0; i + 1 < borders.length; i++) {
    const left = borders[i] as number;
    const right = borders[i + 1] as number;
    if (left <= col && col < right) return { left, right };
  }
  return null;
}

/** The text of `row` between the columns `from` (inclusive) and `to` (exclusive). */
function between(row: string, from: number, to: number): string {
  return placed(row)
    .filter((c) => c.col >= from && c.col < to)
    .map((c) => c.ch)
    .join("");
}

/**
 * The rows of a selection inside one table cell, each cut down to its part of the cell, with the
 * width the cell's text wraps at. `start` is the column the selection starts at on the first row,
 * `end` the column it stops before on the last one. A drag that runs on onto the table's next rule
 * or a blank row ends at the cell's last row. Null unless the selection spans two or more rows of one
 * table row and stays in the cell it starts in.
 */
export function tableCellRowsOf(
  selectedRows: string[],
  start: number,
  selectionEnd: number,
): { rows: SelectedRow[]; cols: number } | null {
  const rows = [...selectedRows];
  let end = selectionEnd;
  while (rows.length > 1 && isRuleOrBlank(rows.at(-1) as string)) {
    rows.pop();
    end = Number.POSITIVE_INFINITY;
  }
  if (rows.length < 2) return null;
  const cell = cellAt(rows[0] as string, start);
  if (cell === null) return null;
  // Claude Code pads a cell's text with one space on each side.
  const textFrom = cell.left + 2;
  const textWidth = cell.right - cell.left - 3;
  const parts: SelectedRow[] = [];
  for (const [i, row] of rows.entries()) {
    const borders = bordersOf(row);
    if (
      borders === null ||
      !borders.includes(cell.left) ||
      !borders.includes(cell.right)
    )
      return null;
    const text = between(row, textFrom, textFrom + textWidth);
    const from = i === 0 ? Math.max(start, textFrom) : textFrom;
    const to =
      i === rows.length - 1
        ? Math.min(end, textFrom + textWidth)
        : textFrom + textWidth;
    parts.push({
      text: between(row, from, to),
      row: text,
      end: widthOf(text.trimEnd()),
      softWrapped: false,
      inToolOutput: false,
    });
  }
  return { rows: parts, cols: textWidth };
}

/** The rows as the terminal copies a selection running from row to row. */
const copiedTextOf = (rows: SelectedRow[]): string =>
  rows.map((r, i) => (i > 0 && !r.softWrapped ? "\n" : "") + r.text).join("");

/**
 * The terminal's selection with Claude Code's wraps joined back, or null when that changes nothing,
 * `copied` is not the plain selection (a wrapped link already copied whole), or the selection does
 * not run from row to row (a column selection made with Alt+drag). A selection inside one table cell
 * keeps only that cell's text.
 */
export function joinedSelectionOf(
  term: SelectionSource & Pick<Terminal, "getSelection">,
  copied: string,
): string | null {
  if (copied !== term.getSelection()) return null;
  const rows = selectedRowsOf(term);
  const range = term.getSelectionPosition();
  if (
    rows === null ||
    range === undefined ||
    rows.length < 2 ||
    copiedTextOf(rows) !== copied
  )
    return null;
  const cell = tableCellRowsOf(
    rows.map((r) => r.row),
    range.start.x,
    range.end.x,
  );
  const joined =
    cell === null
      ? joinHardWraps(rows, term.cols)
      : joinHardWraps(cell.rows, cell.cols).trim();
  return joined === copied ? null : joined;
}
