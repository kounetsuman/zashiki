import {
  type DelimitedRow,
  MAX_TABLE_COLUMNS,
  numericColumns,
  stripByteOrderMark,
  type TableData,
} from "./delimited.js";

const JSON_LINES = /\.(jsonl|ndjson)$/i;

export function isJsonLines(relPath: string): boolean {
  return JSON_LINES.test(relPath);
}

interface ParsedLine {
  readonly line: number;
  readonly source: string;
  /** Each top-level key with its value as written; absent when the line is not a JSON object. */
  readonly members?: ReadonlyMap<string, string>;
}

function endOfString(text: string, quote: number): number {
  let i = quote + 1;
  while (text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
  return i + 1;
}

function endOfValue(text: string, start: number): number {
  let depth = 0;
  let i = start;
  for (; i < text.length; i++) {
    const char = text[i];
    if (char === '"') i = endOfString(text, i) - 1;
    else if (char === "{" || char === "[") depth++;
    else if (char === "}" || char === "]") {
      if (depth === 0) break;
      depth--;
    } else if (char === "," && depth === 0) break;
  }
  return i;
}

/**
 * The members of an object already validated as JSON, read from its text: `Object.keys` would
 * move keys that look like integers to the front, and `JSON.parse` rewrites numbers (`1.50`,
 * integers past 2^53), while the table should show the line as written.
 */
function objectMembers(text: string): Map<string, string> {
  const members = new Map<string, string>();
  let i = text.indexOf("{") + 1;
  for (;;) {
    const quote = text.indexOf('"', i);
    if (quote < 0) return members;
    const keyEnd = endOfString(text, quote);
    const key = JSON.parse(text.slice(quote, keyEnd)) as string;
    const valueStart = text.indexOf(":", keyEnd) + 1;
    const valueEnd = endOfValue(text, valueStart);
    // A key written twice keeps its first position and its last value, as JSON.parse reads it.
    members.set(key, text.slice(valueStart, valueEnd).trim());
    if (text[valueEnd] !== ",") return members;
    i = valueEnd + 1;
  }
}

function parseLine(source: string, line: number): ParsedLine {
  // trim() also drops a byte order mark, which a file joined from several exports carries mid-file.
  const json = source.trim();
  try {
    const value: unknown = JSON.parse(json);
    if (typeof value === "object" && value !== null && !Array.isArray(value))
      return { line, source, members: objectMembers(json) };
  } catch {
    // A broken line keeps its raw text, so it still shows where it sits.
  }
  return { line, source };
}

function cellText(written: string): string {
  if (written.startsWith('"')) return JSON.parse(written) as string;
  if (written === "null") return "";
  if (written.startsWith("{") || written.startsWith("["))
    return JSON.stringify(JSON.parse(written));
  return written;
}

function memberCells(
  members: ReadonlyMap<string, string>,
  columnOf: ReadonlyMap<string, number>,
  keyColumns: number,
): string[] {
  const cells: string[] = [];
  for (const [key, written] of members) {
    const column = columnOf.get(key) as number;
    if (column >= keyColumns) continue;
    while (cells.length < column) cells.push("");
    cells[column] = cellText(written);
  }
  return cells;
}

/**
 * Reads JSON Lines as a table: one row per non-blank line, one column per top-level key in the
 * order the keys first appear. A line that is not a JSON object (broken JSON, an array, a bare
 * value) keeps its raw text in a trailing unnamed column, so every line of the file shows.
 */
export function readJsonLines(text: string): TableData {
  const parsed: ParsedLine[] = [];
  stripByteOrderMark(text)
    .split(/\r?\n|\r/)
    .forEach((source, index) => {
      if (source.trim() !== "") parsed.push(parseLine(source, index + 1));
    });

  const columnOf = new Map<string, number>();
  for (const { members } of parsed)
    for (const key of members?.keys() ?? [])
      if (!columnOf.has(key)) columnOf.set(key, columnOf.size);

  // Objects without a single key would leave the table no column; their text is shown instead.
  const showsAsRaw = (entry: ParsedLine) =>
    entry.members === undefined || columnOf.size === 0;
  const hasRaw = parsed.some(showsAsRaw);
  const keyColumns = Math.min(
    columnOf.size,
    MAX_TABLE_COLUMNS - (hasRaw ? 1 : 0),
  );
  const width = keyColumns + (hasRaw ? 1 : 0);
  const rows: DelimitedRow[] = parsed.map((entry) => {
    if (!showsAsRaw(entry) && entry.members !== undefined)
      return {
        line: entry.line,
        cells: memberCells(entry.members, columnOf, keyColumns),
      };
    const cells = new Array<string>(keyColumns).fill("");
    cells.push(entry.source);
    return { line: entry.line, cells };
  });

  return {
    header: [
      ...[...columnOf.keys()].slice(0, keyColumns),
      ...(hasRaw ? [""] : []),
    ],
    totalColumns: columnOf.size + (hasRaw ? 1 : 0),
    rows,
    numericColumns: numericColumns(rows, width, false),
  };
}
