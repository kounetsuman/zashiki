/** The parts of an xterm buffer cell a snapshot reads (attribute getters return 0 when unset). */
export interface SnapshotCell {
  getChars(): string;
  getWidth(): number;
  isFgRGB(): boolean;
  isFgPalette(): boolean;
  getFgColor(): number;
  isBgRGB(): boolean;
  isBgPalette(): boolean;
  getBgColor(): number;
  isBold(): number;
  isDim(): number;
  isItalic(): number;
  isUnderline(): number;
  isInverse(): number;
  isInvisible(): number;
  isStrikethrough(): number;
}

export interface SnapshotBuffer {
  readonly viewportY: number;
  readonly baseY: number;
  readonly cursorX: number;
  readonly cursorY: number;
  getLine(
    y: number,
  ):
    | { readonly length: number; getCell(x: number): SnapshotCell | undefined }
    | undefined;
}

/** What a Cockpit Terminal's view last displayed: one SGR-styled string per visible row. */
export interface ScreenSnapshot {
  /** The size the screen was captured at; rows wider than another size would wrap. */
  readonly cols: number;
  readonly rows: readonly string[];
  /** Where the cursor sat in the visible rows; null when the viewport was scrolled away from it. */
  readonly cursor: { readonly x: number; readonly y: number } | null;
}

function colorParams(
  base: number,
  isRGB: boolean,
  isPalette: boolean,
  color: number,
): string[] {
  if (isRGB) {
    return [
      String(base + 8),
      "2",
      String((color >> 16) & 0xff),
      String((color >> 8) & 0xff),
      String(color & 0xff),
    ];
  }
  if (!isPalette) return [];
  if (color < 8) return [String(base + color)];
  if (color < 16) return [String(base + 60 + color - 8)];
  return [String(base + 8), "5", String(color)];
}

function sgrOf(cell: SnapshotCell): string {
  const params = ["0"];
  if (cell.isBold()) params.push("1");
  if (cell.isDim()) params.push("2");
  if (cell.isItalic()) params.push("3");
  if (cell.isUnderline()) params.push("4");
  if (cell.isInverse()) params.push("7");
  if (cell.isInvisible()) params.push("8");
  if (cell.isStrikethrough()) params.push("9");
  params.push(
    ...colorParams(30, cell.isFgRGB(), cell.isFgPalette(), cell.getFgColor()),
    ...colorParams(40, cell.isBgRGB(), cell.isBgPalette(), cell.getBgColor()),
  );
  return `\x1b[${params.join(";")}m`;
}

const PLAIN = "\x1b[0m";

function rowText(
  line: ReturnType<SnapshotBuffer["getLine"]>,
  cols: number,
): string {
  if (!line) return "";
  let out = "";
  let pendingSpaces = "";
  let sgr = PLAIN;
  for (let x = 0; x < Math.min(cols, line.length); x++) {
    const cell = line.getCell(x);
    if (!cell || cell.getWidth() === 0) continue;
    const chars = cell.getChars() || " ";
    const cellSgr = sgrOf(cell);
    if (chars === " " && cellSgr === PLAIN) {
      pendingSpaces += " ";
      continue;
    }
    if (pendingSpaces) {
      if (sgr !== PLAIN) out += PLAIN;
      out += pendingSpaces;
      pendingSpaces = "";
      sgr = PLAIN;
    }
    if (cellSgr !== sgr) out += cellSgr;
    sgr = cellSgr;
    out += chars;
  }
  return sgr === PLAIN ? out : out + PLAIN;
}

/** Captures the rows the viewport shows, with their colors and attributes. */
export function captureScreen(
  buffer: SnapshotBuffer,
  cols: number,
  rows: number,
): ScreenSnapshot {
  const lines: string[] = [];
  for (let y = 0; y < rows; y++) {
    lines.push(rowText(buffer.getLine(buffer.viewportY + y), cols));
  }
  const cursorShown = buffer.viewportY === buffer.baseY;
  return {
    cols,
    rows: lines,
    cursor: cursorShown ? { x: buffer.cursorX, y: buffer.cursorY } : null,
  };
}

/**
 * What to write into an empty terminal to paint `snapshot`. Each row is placed by absolute position
 * so a row as wide as the terminal does not wrap into the next.
 */
export function paintScreen(snapshot: ScreenSnapshot): string {
  const rows = snapshot.rows
    .map((row, y) => (row ? `\x1b[${y + 1};1H${row}` : ""))
    .join("");
  const cursor = snapshot.cursor
    ? `\x1b[${snapshot.cursor.y + 1};${snapshot.cursor.x + 1}H`
    : "";
  return `${PLAIN}\x1b[?25l\x1b[H\x1b[2J\x1b[3J${rows}${PLAIN}${cursor}`;
}

/**
 * What to write into a terminal of `rows` rows to replace whatever it shows with `contents`, cursor
 * hidden. `roomAbove` blank lines are left above it, so growing the terminal by that much pulls them
 * in and keeps the screen at the bottom, as it does in a terminal with history.
 */
export function clearedScreen(
  contents: string,
  rows = 0,
  roomAbove = 0,
): string {
  const room = roomAbove > 0 ? "\n".repeat(rows - 1 + roomAbove) : "";
  return `${PLAIN}\x1b[?25l\x1b[H\x1b[2J\x1b[3J${room}${contents}${PLAIN}\x1b[?25l`;
}

/** Typed input drawn dimmed in place, for keys sent before the live screen is shown. */
export function dimmedEcho(input: string): string {
  const printable = input
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strips escape sequences from typed input.
    .replace(/\x1b(\[[0-9;?]*[ -/]*[@-~]|O.|.)/g, "")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strips control characters from typed input.
    .replace(/[\x00-\x1f\x7f]/g, "");
  return printable ? `\x1b[2m${printable}\x1b[22m` : "";
}
