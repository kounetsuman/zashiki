/**
 * Reading JSON Lines (one JSON value per line) as a table: each object is a row and its
 * top-level keys are the columns (pure functions; rendering lives in DelimitedTable).
 */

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

type ParsedLine =
  | { readonly line: number; readonly object: Record<string, unknown> }
  | { readonly line: number; readonly raw: string };

function parseLine(text: string, line: number): ParsedLine {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === "object" && value !== null && !Array.isArray(value))
      return { line, object: value as Record<string, unknown> };
  } catch {
    // Kept as raw text below, so a broken line still shows where it sits.
  }
  return { line, raw: text };
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

function objectCells(
  object: Record<string, unknown>,
  columnOf: ReadonlyMap<string, number>,
  width: number,
): string[] {
  const cells: string[] = [];
  for (const [key, value] of Object.entries(object)) {
    const column = columnOf.get(key) as number;
    if (column >= width) continue;
    while (cells.length < column) cells.push("");
    cells[column] = cellText(value);
  }
  return cells;
}

/**
 * Reads the text as a table. A line that is not a JSON object (broken JSON, an array, a bare
 * value) keeps its raw text in a trailing unnamed column, so every line of the file shows.
 */
export function readJsonLines(text: string): TableData {
  const parsed: ParsedLine[] = [];
  stripByteOrderMark(text)
    .split(/\r?\n|\r/)
    .forEach((source, index) => {
      const trimmed = source.trim();
      if (trimmed !== "") parsed.push(parseLine(trimmed, index + 1));
    });

  const columnOf = new Map<string, number>();
  let hasRaw = false;
  for (const entry of parsed) {
    if ("raw" in entry) {
      hasRaw = true;
      continue;
    }
    for (const key of Object.keys(entry.object))
      if (!columnOf.has(key)) columnOf.set(key, columnOf.size);
  }

  const rawColumn = columnOf.size;
  const totalColumns = rawColumn + (hasRaw ? 1 : 0);
  const width = Math.min(totalColumns, MAX_TABLE_COLUMNS);
  const rows: DelimitedRow[] = parsed.map((entry) => {
    if ("object" in entry)
      return {
        line: entry.line,
        cells: objectCells(entry.object, columnOf, width),
      };
    if (rawColumn >= width) return { line: entry.line, cells: [] };
    const cells = new Array<string>(rawColumn).fill("");
    cells.push(entry.raw);
    return { line: entry.line, cells };
  });

  const header = [...columnOf.keys(), ...(hasRaw ? [""] : [])].slice(0, width);
  return {
    header,
    totalColumns,
    rows,
    numericColumns: numericColumns(rows, width, false),
  };
}
