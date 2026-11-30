import { describe, expect, it } from "vitest";

import { MAX_TABLE_COLUMNS } from "./delimited.js";
import { isJsonLines, readJsonLines } from "./json-lines.js";

const cellsOf = (table: ReturnType<typeof readJsonLines>) =>
  table.rows.map((r) => r.cells);

describe("isJsonLines", () => {
  it("accepts the JSON Lines extensions", () => {
    expect(isJsonLines("logs/run.jsonl")).toBe(true);
    expect(isJsonLines("logs/run.NDJSON")).toBe(true);
  });

  it("rejects everything else", () => {
    expect(isJsonLines("package.json")).toBe(false);
    expect(isJsonLines("data.csv")).toBe(false);
    expect(isJsonLines("jsonl")).toBe(false);
  });
});

describe("readJsonLines", () => {
  it("makes one row per object, the columns being the keys in first-seen order", () => {
    const table = readJsonLines(
      '{"name":"ada","age":36}\n{"age":41,"name":"alan","role":"x"}\n',
    );
    expect(table.header).toEqual(["name", "age", "role"]);
    expect(cellsOf(table)).toEqual([
      ["ada", "36"],
      ["alan", "41", "x"],
    ]);
  });

  it("numbers the rows by the file's own lines, skipping blank lines", () => {
    const table = readJsonLines('{"a":1}\n\n  \r\n{"a":2}\r\n');
    expect(table.rows.map((r) => r.line)).toEqual([1, 4]);
  });

  it("writes scalars as JSON, nested values as compact JSON, and null as blank", () => {
    const table = readJsonLines(
      '{"s":"x y","n":1.5,"b":false,"z":null,"o":{"k": [1, 2]}}\n',
    );
    expect(cellsOf(table)).toEqual([
      ["x y", "1.5", "false", "", '{"k":[1,2]}'],
    ]);
  });

  it("leaves a key a record lacks blank", () => {
    const table = readJsonLines('{"a":1,"b":2}\n{"b":3}\n');
    expect(cellsOf(table)).toEqual([
      ["1", "2"],
      ["", "3"],
    ]);
  });

  it("keeps a line that is not an object, its raw text in a trailing unnamed column", () => {
    const table = readJsonLines('{"a":1}\nnot json\n[1,2]\n"text"\n');
    expect(table.header).toEqual(["a", ""]);
    expect(cellsOf(table)).toEqual([
      ["1"],
      ["", "not json"],
      ["", "[1,2]"],
      ["", '"text"'],
    ]);
  });

  it("marks a column numeric when every filled cell is a number", () => {
    const table = readJsonLines(
      '{"n":2,"s":"a"}\n{"n":10,"s":"3"}\n{"s":"b"}\n',
    );
    expect(table.numericColumns).toEqual([true, false]);
  });

  it("reads through a byte order mark", () => {
    expect(readJsonLines('﻿{"a":1}\n').header).toEqual(["a"]);
  });

  it("caps the columns, reporting how many the records hold", () => {
    const wide = Object.fromEntries(
      Array.from({ length: MAX_TABLE_COLUMNS + 5 }, (_, i) => [`k${i}`, i]),
    );
    const table = readJsonLines(`${JSON.stringify(wide)}\n`);
    expect(table.header).toHaveLength(MAX_TABLE_COLUMNS);
    expect(table.totalColumns).toBe(MAX_TABLE_COLUMNS + 5);
    expect(table.rows[0]?.cells).toHaveLength(MAX_TABLE_COLUMNS);
  });

  it("has no columns for an empty file", () => {
    expect(readJsonLines("").header).toEqual([]);
  });
});
