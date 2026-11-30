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

  it("reads a line opening with a byte order mark mid-file as an object", () => {
    const table = readJsonLines('{"a":1}\n\uFEFF{"a":2}\n');
    expect(table.header).toEqual(["a"]);
    expect(cellsOf(table)).toEqual([["1"], ["2"]]);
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

  it("keeps the written order of keys that look like numbers", () => {
    const table = readJsonLines('{"name":"a","10":"x","2":"y"}\n');
    expect(table.header).toEqual(["name", "10", "2"]);
    expect(cellsOf(table)).toEqual([["a", "x", "y"]]);
  });

  it("shows numbers as the file writes them", () => {
    const table = readJsonLines(
      '{"v":1.50,"e":1e2,"id":12345678901234567890}\n',
    );
    expect(cellsOf(table)).toEqual([["1.50", "1e2", "12345678901234567890"]]);
  });

  it("reads a key written twice as its last value, at its first position", () => {
    const table = readJsonLines('{"a":1,"b":2,"a":3}\n');
    expect(table.header).toEqual(["a", "b"]);
    expect(cellsOf(table)).toEqual([["3", "2"]]);
  });

  it("reads keys and values holding braces, quotes and escapes", () => {
    const table = readJsonLines(
      '{ "k\\"}" : "v,{]" , "n" : { "x" : [ 1 , "}" ] } }\n',
    );
    expect(table.header).toEqual(['k"}', "n"]);
    expect(cellsOf(table)).toEqual([["v,{]", '{"x":[1,"}"]}']]);
  });

  it("shows keyless objects as their raw text rather than an empty table", () => {
    const table = readJsonLines("{}\n{ }\n");
    expect(table.header).toEqual([""]);
    expect(cellsOf(table)).toEqual([["{}"], ["{ }"]]);
  });

  it("keeps a broken line's text whole, spaces included", () => {
    const table = readJsonLines("  not json\t\n");
    expect(cellsOf(table)).toEqual([["  not json\t"]]);
  });

  it("keeps the raw column within the column cap", () => {
    const wide = Object.fromEntries(
      Array.from({ length: MAX_TABLE_COLUMNS + 5 }, (_, i) => [`k${i}`, i]),
    );
    const table = readJsonLines(`${JSON.stringify(wide)}\nbroken\n`);
    expect(table.header).toHaveLength(MAX_TABLE_COLUMNS);
    expect(table.header.at(-1)).toBe("");
    expect(table.totalColumns).toBe(MAX_TABLE_COLUMNS + 6);
    expect(table.rows[1]?.cells.at(-1)).toBe("broken");
    expect(table.rows[1]?.cells).toHaveLength(MAX_TABLE_COLUMNS);
  });

  it("has no columns for an empty file", () => {
    expect(readJsonLines("").header).toEqual([]);
  });
});
